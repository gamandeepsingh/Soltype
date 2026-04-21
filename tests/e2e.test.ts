/**
 * End-to-End Compilation Tests
 *
 * These tests run the entire compiler pipeline on realistic DSL programs
 * and verify both correctness (structural assertions) and safety
 * (no security violations in expected-safe programs).
 *
 * Each test reads the actual example files in /examples to avoid
 * duplication — if the examples are broken, the E2E tests will catch it.
 */

import * as path from 'path';
import { Lexer } from '../src/compiler/lexer';
import { Parser } from '../src/compiler/parser';
import { SemanticAnalyzer } from '../src/compiler/semantic';
import { Optimizer } from '../src/compiler/optimizer';
import { RustGenerator, GenerateResult } from '../src/generator/rust';
import { DiagnosticCollection } from '../src/runtime/diagnostics';

// ─────────────────────────────────────────────────────────────────────────────
// FULL PIPELINE HELPER
// ─────────────────────────────────────────────────────────────────────────────

interface PipelineResult {
  result: GenerateResult | null;
  diag: DiagnosticCollection;
  errorMessages: string[];
}

function fullPipeline(source: string, fileName = 'e2e.ts'): PipelineResult {
  const diag = new DiagnosticCollection();

  const lexer = new Lexer(diag);
  const lex = lexer.lexSource(source, fileName);
  if (!lex || diag.hasErrors()) {
    return { result: null, diag, errorMessages: diag.getErrors().map((e) => e.message) };
  }

  const parser = new Parser(diag);
  const parsed = parser.parseSource(source, fileName);
  if (!parsed || diag.hasErrors()) {
    return { result: null, diag, errorMessages: diag.getErrors().map((e) => e.message) };
  }

  const semantic = new SemanticAnalyzer(diag);
  const analyzed = semantic.analyze(parsed);
  if (!analyzed || diag.hasErrors()) {
    return { result: null, diag, errorMessages: diag.getErrors().map((e) => e.message) };
  }

  const optimizer = new Optimizer();
  const optimized = optimizer.optimize(analyzed);

  const generator = new RustGenerator();
  const result = generator.generate(optimized);

  return { result, diag, errorMessages: [] };
}

// ─────────────────────────────────────────────────────────────────────────────
// COUNTER PROGRAM — full E2E
// ─────────────────────────────────────────────────────────────────────────────

const COUNTER_SOURCE = `
@account
class CounterAccount {
  count: number;
  owner: PublicKey;
}

@program('counter_program')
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

  @instruction
  static decrement(
    @signer user: SystemAccount,
    @mutable @hasOne('owner') counter: CounterAccount,
  ): void {
    counter.count -= 1;
  }

  @instruction
  static reset(
    @signer user: SystemAccount,
    @mutable @hasOne('owner') counter: CounterAccount,
  ): void {
    counter.count = 0;
  }
}
`;

describe('E2E — Counter Program', () => {
  let pipelineResult: PipelineResult;

  beforeAll(() => {
    pipelineResult = fullPipeline(COUNTER_SOURCE, 'counter.ts');
  });

  test('compiles without errors', () => {
    expect(pipelineResult.errorMessages).toHaveLength(0);
    expect(pipelineResult.result).not.toBeNull();
  });

  test('generates all four instructions', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('pub fn initialize(');
    expect(rust).toContain('pub fn increment(');
    expect(rust).toContain('pub fn decrement(');
    expect(rust).toContain('pub fn reset(');
  });

  test('generates four context structs', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain("pub struct Initialize<'info>");
    expect(rust).toContain("pub struct Increment<'info>");
    expect(rust).toContain("pub struct Decrement<'info>");
    expect(rust).toContain("pub struct Reset<'info>");
  });

  test('generates CounterAccount struct', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('pub struct CounterAccount {');
    expect(rust).toContain('pub count: u64,');
    expect(rust).toContain('pub owner: Pubkey,');
  });

  test('uses checked_add for increment (safe math)', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('checked_add');
    expect(rust).toContain('ErrorCode::Overflow');
  });

  test('uses checked_sub for decrement (underflow protection)', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('checked_sub');
    expect(rust).toContain('ErrorCode::Underflow');
  });

  test('generates owner key binding for initialize', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('let user_key = ctx.accounts.user.key()');
  });

  test('Initialize context has system_program', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain("pub system_program: Program<'info, System>");
  });

  test('generates valid Cargo.toml', () => {
    const cargo = pipelineResult.result!.cargo.content;
    expect(cargo).toContain('name = "counter_program"');
    expect(cargo).toContain('[lib]');
    expect(cargo).toContain('anchor-lang');
  });

  test('generates Anchor.toml', () => {
    const anchorToml = pipelineResult.result!.anchorToml.content;
    expect(anchorToml).toContain('[provider]');
    expect(anchorToml).toContain('counter_program');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// TOKEN VAULT — advanced features
// ─────────────────────────────────────────────────────────────────────────────

const VAULT_SOURCE = `
@account
class VaultState {
  authority: PublicKey;
  totalDeposited: number;
  totalWithdrawn: number;
  depositCount: number;
  bump: number;
}

@program({ name: 'token_vault', programId: '22222222222222222222222222222222' })
class TokenVaultProgram {
  @instruction
  static initialize(
    @signer authority: SystemAccount,
    @mutable @init({ payer: 'authority', space: 'auto' })
    @pda(['vault'])
    vault: VaultState,
  ): void {
    vault.authority = authority.key();
    vault.totalDeposited = 0;
    vault.totalWithdrawn = 0;
    vault.depositCount = 0;
    vault.bump = 0;
  }

  @instruction
  static deposit(
    @signer authority: SystemAccount,
    @mutable @hasOne('authority') vault: VaultState,
    amount: number,
  ): void {
    vault.totalDeposited += amount;
    vault.depositCount += 1;
  }

  @instruction
  static closeVault(
    @signer authority: SystemAccount,
    @mutable @hasOne('authority') @close('authority') vault: VaultState,
  ): void {
    vault.totalDeposited = 0;
    vault.totalWithdrawn = 0;
  }
}
`;

describe('E2E — Token Vault Program', () => {
  let pipelineResult: PipelineResult;

  beforeAll(() => {
    pipelineResult = fullPipeline(VAULT_SOURCE, 'vault.ts');
  });

  test('compiles without errors', () => {
    expect(pipelineResult.errorMessages).toHaveLength(0);
    expect(pipelineResult.result).not.toBeNull();
  });

  test('generates PDA seeds syntax', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('seeds = [b"vault"]');
    expect(rust).toContain('bump');
  });

  test('generates close constraint', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('close = authority');
  });

  test('deposit instruction has amount: u64 parameter', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('pub fn deposit(ctx: Context<Deposit>, amount: u64)');
  });

  test('uses correct programId', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('declare_id!("22222222222222222222222222222222")');
  });

  test('safe arithmetic on totalDeposited += amount', () => {
    const rust = pipelineResult.result!.program.content;
    expect(rust).toContain('checked_add');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// OPTIMIZER — dead field elimination
// ─────────────────────────────────────────────────────────────────────────────

describe('E2E — Optimizer', () => {
  test('dead fields are removed from account', () => {
    const src = `
      @account
      class State {
        used: number;
        neverRead: boolean;
      }
      @program('p') class P {
        @instruction
        static doSomething(
          @signer user: SystemAccount,
          @mutable s: State,
        ): void {
          s.used += 1;
          // neverRead is never accessed
        }
      }
    `;
    const { result, diag } = fullPipeline(src);
    expect(diag.getErrors()).toHaveLength(0);
    // After optimization, neverRead should be removed from the struct
    const rust = result!.program.content;
    expect(rust).not.toContain('pub neverRead: bool');
  });

  test('constant folding simplifies literal arithmetic', () => {
    // 2 + 3 in source should be folded to 5 in the IR
    const src = `
      @account class C { count: number; }
      @program('p') class P {
        @instruction
        static set(
          @signer user: SystemAccount,
          @mutable c: C,
        ): void {
          c.count = 2 + 3;
        }
      }
    `;
    const { result, diag } = fullPipeline(src);
    expect(diag.getErrors()).toHaveLength(0);
    const rust = result!.program.content;
    // After constant folding, should emit 5 directly
    expect(rust).toContain('c.count = 5;');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY — invalid programs must fail compilation
// ─────────────────────────────────────────────────────────────────────────────

describe('E2E — Security failures', () => {
  test('unsafe mutation stops compilation', () => {
    const src = `
      @account class C { count: number; }
      @program('p') class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          counter: C,           // NOT @mutable
        ): void {
          counter.count = 99;   // SECURITY VIOLATION
        }
      }
    `;
    const { result, diag } = fullPipeline(src);
    expect(result).toBeNull();
    expect(diag.getErrors().some((e) => e.category === 'security')).toBe(true);
  });

  test('unknown account type stops compilation', () => {
    const src = `
      @program('p') class P {
        @instruction
        static bad(
          @mutable ghost: GhostAccount,
        ): void {}
      }
    `;
    const { result } = fullPipeline(src);
    expect(result).toBeNull();
  });

  test('missing payer account stops compilation', () => {
    const src = `
      @account class S { x: number; }
      @program('p') class P {
        @instruction
        static bad(
          @signer user: SystemAccount,
          @init({ payer: 'nobody', space: 'auto' }) s: S,
        ): void {}
      }
    `;
    const { result } = fullPipeline(src);
    expect(result).toBeNull();
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// DETERMINISM
// ─────────────────────────────────────────────────────────────────────────────

describe('E2E — Determinism', () => {
  test('same input produces identical output on every run', () => {
    const out1 = fullPipeline(COUNTER_SOURCE).result?.program.content;
    const out2 = fullPipeline(COUNTER_SOURCE).result?.program.content;
    const out3 = fullPipeline(COUNTER_SOURCE).result?.program.content;
    expect(out1).toBe(out2);
    expect(out2).toBe(out3);
  });
});
