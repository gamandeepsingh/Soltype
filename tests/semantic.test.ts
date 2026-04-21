/**
 * Semantic Analyzer Tests
 *
 * Verifies type resolution, cross-reference validation, and security checks.
 * These tests run the full parse → semantic pipeline and assert on diagnostics.
 */

import { Parser } from '../src/compiler/parser';
import { SemanticAnalyzer } from '../src/compiler/semantic';
import { DiagnosticCollection } from '../src/runtime/diagnostics';
import type { ProgramIR } from '../src/compiler/ir/types';

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function analyze(source: string): { ir: ProgramIR | null; diag: DiagnosticCollection } {
  const diag = new DiagnosticCollection();
  const parser = new Parser(diag);
  const semantic = new SemanticAnalyzer(diag);

  const parsed = parser.parseSource(source, 'test.ts');
  if (!parsed) return { ir: null, diag };

  const analyzed = semantic.analyze(parsed);
  return { ir: analyzed, diag };
}

function hasError(diag: DiagnosticCollection, code: string): boolean {
  return diag.getErrors().some((e) => e.code === code);
}

function hasSecurity(diag: DiagnosticCollection, code: string): boolean {
  return diag.getErrors().some((e) => e.category === 'security' && e.code === code);
}

// ─────────────────────────────────────────────────────────────────────────────
// VALID PROGRAMS — should pass semantic analysis
// ─────────────────────────────────────────────────────────────────────────────

describe('Semantic — valid programs', () => {
  test('simple counter program passes', () => {
    const { ir, diag } = analyze(`
      @account
      class CounterAccount { count: number; owner: PublicKey; }
      @program('counter')
      class CounterProgram {
        @instruction
        static init(
          @signer user: SystemAccount,
          @mutable @init({ payer: 'user', space: 'auto' }) counter: CounterAccount,
        ): void {
          counter.count = 0;
          counter.owner = user.key();
        }
        @instruction
        static inc(
          @signer user: SystemAccount,
          @mutable @hasOne('owner') counter: CounterAccount,
        ): void {
          counter.count += 1;
        }
      }
    `);
    const errors = diag.getErrors();
    expect(errors).toHaveLength(0);
    expect(ir).not.toBeNull();
  });

  test('program with non-account parameter passes', () => {
    const { ir, diag } = analyze(`
      @account class Vault { total: number; authority: PublicKey; }
      @program('vault')
      class V {
        @instruction
        static deposit(
          @signer auth: SystemAccount,
          @mutable @hasOne('authority') vault: Vault,
          amount: number,
        ): void { vault.total += amount; }
      }
    `);
    expect(diag.getErrors()).toHaveLength(0);
    expect(ir).not.toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY VIOLATIONS
// ─────────────────────────────────────────────────────────────────────────────

describe('Semantic — security: unsafe mutation', () => {
  test('[X001] mutating a non-@mutable account errors', () => {
    const { diag } = analyze(`
      @account class Counter { count: number; }
      @program('p')
      class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          counter: Counter,          // NOT @mutable
        ): void {
          counter.count = 10;        // mutation of non-mutable account
        }
      }
    `);
    expect(hasSecurity(diag, 'X001')).toBe(true);
  });

  test('mutating a @mutable account is allowed', () => {
    const { diag } = analyze(`
      @account class Counter { count: number; }
      @program('p')
      class P {
        @instruction
        static ok(
          @signer user: SystemAccount,
          @mutable counter: Counter,
        ): void { counter.count = 10; }
      }
    `);
    expect(hasSecurity(diag, 'X001')).toBe(false);
  });

  test('@init-ed account can be mutated (init implies mutable)', () => {
    const { diag } = analyze(`
      @account class Counter { count: number; }
      @program('p')
      class P {
        @instruction
        static init(
          @signer user: SystemAccount,
          @init({ payer: 'user', space: 'auto' }) counter: Counter,
        ): void { counter.count = 0; }
      }
    `);
    expect(hasSecurity(diag, 'X001')).toBe(false);
  });
});

describe('Semantic — security: PDA + signer conflict', () => {
  test('[X001] PDA account cannot also be @signer', () => {
    const { diag } = analyze(`
      @account class State { bump: number; }
      @program('p')
      class P {
        @instruction
        static bad(
          @signer @pda(['vault']) state: State,
        ): void {}
      }
    `);
    expect(diag.getErrors().some((e) => e.code === 'X001')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CROSS-REFERENCE VALIDATION
// ─────────────────────────────────────────────────────────────────────────────

describe('Semantic — cross-reference validation', () => {
  test('[E001] unknown account type errors', () => {
    const { diag } = analyze(`
      @program('p')
      class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          @mutable mystery: NonExistentAccount,
        ): void {}
      }
    `);
    expect(hasError(diag, 'E001')).toBe(true);
  });

  test('[E003] @init payer must be an account in the instruction', () => {
    const { diag } = analyze(`
      @account class State { x: number; }
      @program('p')
      class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          @mutable @init({ payer: 'nonexistent', space: 'auto' }) state: State,
        ): void {}
      }
    `);
    expect(hasError(diag, 'E003')).toBe(true);
  });

  test('[E004] @hasOne field must exist on the account type', () => {
    const { diag } = analyze(`
      @account class Counter { count: number; }   // no 'owner' field
      @program('p')
      class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          @mutable @hasOne('owner') counter: Counter,
        ): void {}
      }
    `);
    expect(hasError(diag, 'E004')).toBe(true);
  });

  test('@hasOne field exists — no error', () => {
    const { diag } = analyze(`
      @account class Counter { count: number; owner: PublicKey; }
      @program('p')
      class P {
        @instruction
        static ok(
          @signer user: SystemAccount,
          @mutable @hasOne('owner') counter: Counter,
        ): void {}
      }
    `);
    expect(hasError(diag, 'E004')).toBe(false);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DUPLICATE DETECTION
// ─────────────────────────────────────────────────────────────────────────────

describe('Semantic — duplicates', () => {
  test('[E007] duplicate instruction names error', () => {
    const { diag } = analyze(`
      @program('p')
      class P {
        @instruction static foo(): void {}
        @instruction static foo(): void {}
      }
    `);
    expect(hasError(diag, 'E007')).toBe(true);
  });

  test('[E008] duplicate account definitions error', () => {
    const { diag } = analyze(`
      @account class A { x: number; }
      @account class A { y: number; }
      @program('p') class P {}
    `);
    expect(hasError(diag, 'E008')).toBe(true);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CONSTRAINT COMBINATIONS
// ─────────────────────────────────────────────────────────────────────────────

describe('Semantic — constraint validation', () => {
  test('warns on redundant @mutable + @init', () => {
    const { diag } = analyze(`
      @account class S { x: number; }
      @program('p')
      class P {
        @instruction
        static ok(
          @signer user: SystemAccount,
          @mutable @init({ payer: 'user', space: 'auto' }) s: S,
        ): void {}
      }
    `);
    expect(diag.getWarnings().some((w) => w.code === 'E010')).toBe(true);
    expect(diag.hasErrors()).toBe(false); // only a warning, not an error
  });
});
