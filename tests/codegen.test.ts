/**
 * Code Generation Tests — Golden Output
 *
 * These are "golden file" tests: we assert that specific DSL inputs produce
 * exact expected Rust fragments. If a change in the generator alters the
 * output, these tests will fail, prompting an explicit update.
 *
 * Conventions:
 *   - `.toContain()` for structural fragments (order-independent sections)
 *   - `.toMatch()` for line-order-sensitive blocks
 *   - Full golden comparison only for small/stable programs
 */

import { Parser } from '../src/compiler/parser';
import { SemanticAnalyzer } from '../src/compiler/semantic';
import { Optimizer } from '../src/compiler/optimizer';
import { RustGenerator } from '../src/generator/rust';
import { DiagnosticCollection } from '../src/runtime/diagnostics';

// ─────────────────────────────────────────────────────────────────────────────
// PIPELINE HELPER
// ─────────────────────────────────────────────────────────────────────────────

function compile(source: string): string | null {
  const diag = new DiagnosticCollection();
  const parser = new Parser(diag);
  const semantic = new SemanticAnalyzer(diag);
  const optimizer = new Optimizer();
  const generator = new RustGenerator();

  const parsed = parser.parseSource(source, 'test.ts');
  if (!parsed || diag.hasErrors()) return null;

  const analyzed = semantic.analyze(parsed);
  if (!analyzed || diag.hasErrors()) return null;

  const optimized = optimizer.optimize(analyzed);
  const result = generator.generate(optimized);
  return result.program.content;
}

// ─────────────────────────────────────────────────────────────────────────────
// PREAMBLE
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — preamble', () => {
  test('emits anchor prelude import', () => {
    const rust = compile(`
      @program('test') class P {}
    `);
    expect(rust).toContain('use anchor_lang::prelude::*;');
  });

  test('emits declare_id!', () => {
    const rust = compile(`
      @program({ name: 'test', programId: 'ABC' }) class P {}
    `);
    expect(rust).toContain('declare_id!("ABC");');
  });

  test('emits #[program] mod with correct name', () => {
    const rust = compile(`@program('my_counter') class P {}`);
    expect(rust).toContain('#[program]');
    expect(rust).toContain('pub mod my_counter {');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT STRUCTS
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — account structs', () => {
  const src = `
    @account
    class CounterAccount { count: number; owner: PublicKey; active: boolean; }
    @program('p') class P {}
  `;

  test('emits #[account] attribute', () => {
    const rust = compile(src);
    expect(rust).toContain('#[account]');
  });

  test('emits #[derive(InitSpace)]', () => {
    const rust = compile(src);
    expect(rust).toContain('#[derive(InitSpace)]');
  });

  test('maps number → u64', () => {
    const rust = compile(src);
    expect(rust).toContain('pub count: u64,');
  });

  test('maps PublicKey → Pubkey', () => {
    const rust = compile(src);
    expect(rust).toContain('pub owner: Pubkey,');
  });

  test('maps boolean → bool', () => {
    const rust = compile(src);
    expect(rust).toContain('pub active: bool,');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CONTEXT STRUCTS
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — context structs', () => {
  const counterSrc = `
    @account
    class CounterAccount { count: number; owner: PublicKey; }
    @program('counter')
    class CounterProgram {
      @instruction
      static initialize(
        @signer user: SystemAccount,
        @mutable @init({ payer: 'user', space: 'auto' }) counter: CounterAccount,
      ): void {
        counter.count = 0;
        counter.owner = user.key();
      }
      @instruction
      static increment(
        @signer user: SystemAccount,
        @mutable @hasOne('owner') counter: CounterAccount,
      ): void {
        counter.count += 1;
      }
    }
  `;

  test('emits #[derive(Accounts)] for Initialize', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('#[derive(Accounts)]');
    expect(rust).toContain("pub struct Initialize<'info>");
  });

  test('emits Signer type for @signer user', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain("pub user: Signer<'info>");
  });

  test('emits init constraint with space = InitSpace', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('init,');
    expect(rust).toContain('payer = user,');
    expect(rust).toContain('space = 8 + CounterAccount::INIT_SPACE,');
  });

  test('emits system_program when @init is present', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain("pub system_program: Program<'info, System>");
  });

  test('emits has_one constraint in Increment context', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('has_one = owner');
  });

  test('emits mut constraint for @mutable account in Increment', () => {
    const rust = compile(counterSrc)!;
    // The increment context should have mut for counter
    expect(rust).toContain('#[account(');
    expect(rust).toContain('mut,');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INSTRUCTION FUNCTIONS
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — instruction functions', () => {
  const counterSrc = `
    @account
    class CounterAccount { count: number; owner: PublicKey; }
    @program('counter')
    class CounterProgram {
      @instruction
      static initialize(
        @signer user: SystemAccount,
        @mutable @init({ payer: 'user', space: 'auto' }) counter: CounterAccount,
      ): void {
        counter.count = 0;
        counter.owner = user.key();
      }
      @instruction
      static increment(
        @signer user: SystemAccount,
        @mutable @hasOne('owner') counter: CounterAccount,
      ): void {
        counter.count += 1;
      }
    }
  `;

  test('emits pub fn initialize with Context<Initialize>', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('pub fn initialize(ctx: Context<Initialize>) -> Result<()>');
  });

  test('emits Ok(()) at end of function', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('Ok(())');
  });

  test('emits pre-computed key binding for key_of', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('let user_key = ctx.accounts.user.key();');
  });

  test('emits mutable reference for @mutable account', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('let counter = &mut ctx.accounts.counter;');
  });

  test('emits counter.count = 0; assignment', () => {
    const rust = compile(counterSrc)!;
    expect(rust).toContain('counter.count = 0;');
  });

  test('emits safe arithmetic for +=', () => {
    const rust = compile(counterSrc)!;
    // safe_assign with + uses checked_add
    expect(rust).toContain('checked_add');
    expect(rust).toContain('ok_or(error!(ErrorCode::Overflow))');
  });

  test('emits checked_sub for -= (underflow)', () => {
    const decrSrc = `
      @account class C { count: number; owner: PublicKey; }
      @program('p') class P {
        @instruction
        static dec(
          @signer user: SystemAccount,
          @mutable @hasOne('owner') c: C,
        ): void { c.count -= 1; }
      }
    `;
    const rust = compile(decrSrc)!;
    expect(rust).toContain('checked_sub');
    expect(rust).toContain('ErrorCode::Underflow');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// NON-ACCOUNT PARAMETERS
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — instruction with value parameters', () => {
  test('emits amount: u64 in function signature', () => {
    const src = `
      @account class Vault { total: number; authority: PublicKey; }
      @program('vault') class V {
        @instruction
        static deposit(
          @signer auth: SystemAccount,
          @mutable @hasOne('authority') vault: Vault,
          amount: number,
        ): void { vault.total += amount; }
      }
    `;
    const rust = compile(src)!;
    expect(rust).toContain('pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()>');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ERROR CODES
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — error codes', () => {
  test('emits #[error_code] enum', () => {
    const rust = compile(`@program('p') class P {}`)!;
    expect(rust).toContain('#[error_code]');
    expect(rust).toContain('pub enum ErrorCode {');
  });

  test('emits Overflow variant', () => {
    const rust = compile(`@program('p') class P {}`)!;
    expect(rust).toContain('Overflow,');
    expect(rust).toContain('#[msg("Arithmetic overflow")]');
  });

  test('emits Underflow variant', () => {
    const rust = compile(`@program('p') class P {}`)!;
    expect(rust).toContain('Underflow,');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PDA GENERATION
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — PDA accounts', () => {
  test('emits seeds = [...] and bump in context struct', () => {
    const src = `
      @account class Vault { bump: number; }
      @program('p') class P {
        @instruction
        static init(
          @signer auth: SystemAccount,
          @mutable @init({ payer: 'auth', space: 'auto' }) @pda(['vault'])
          vault: Vault,
        ): void {}
      }
    `;
    const rust = compile(src)!;
    expect(rust).toContain('seeds = [b"vault"]');
    expect(rust).toContain('bump');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// CARGO.TOML
// ─────────────────────────────────────────────────────────────────────────────

describe('Codegen — Cargo.toml', () => {
  test('generates valid Cargo.toml', () => {
    const diag = new DiagnosticCollection();
    const parser = new Parser(diag);
    const semantic = new SemanticAnalyzer(diag);
    const optimizer = new Optimizer();
    const generator = new RustGenerator();

    const src = `@program('my_program') class P {}`;
    const parsed = parser.parseSource(src, 'test.ts');
    const analyzed = semantic.analyze(parsed!);
    const optimized = optimizer.optimize(analyzed!);
    const result = generator.generate(optimized);

    expect(result.cargo.content).toContain('[package]');
    expect(result.cargo.content).toContain('name = "my_program"');
    expect(result.cargo.content).toContain('anchor-lang');
    expect(result.cargo.content).toContain('crate-type = ["cdylib", "lib"]');
  });
});
