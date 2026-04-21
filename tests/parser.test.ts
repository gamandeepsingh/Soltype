/**
 * Parser Unit Tests
 *
 * Tests the TS AST → IR translation layer in isolation.
 * The semantic analyzer is NOT invoked — we test raw parse output.
 */

import { Parser } from '../src/compiler/parser';
import { DiagnosticCollection } from '../src/runtime/diagnostics';
import type { ProgramIR, AccountIR, InstructionIR, AccountRefIR, ConstraintIR } from '../src/compiler/ir/types';

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function parse(source: string, file = 'test.ts'): { ir: ProgramIR | null; diag: DiagnosticCollection } {
  const diag = new DiagnosticCollection();
  const parser = new Parser(diag);
  const ir = parser.parseSource(source, file);
  return { ir, diag };
}

function findConstraint<K extends ConstraintIR['kind']>(
  ref: AccountRefIR,
  kind: K,
): Extract<ConstraintIR, { kind: K }> | undefined {
  return ref.constraints.find((c) => c.kind === kind) as Extract<ConstraintIR, { kind: K }> | undefined;
}

// ─────────────────────────────────────────────────────────────────────────────
// PROGRAM DISCOVERY
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser — program discovery', () => {
  test('parses @program class with string name', () => {
    const { ir, diag } = parse(`
      @program('my_program')
      class MyProgram {}
    `);
    expect(diag.hasErrors()).toBe(false);
    expect(ir).not.toBeNull();
    expect(ir!.name).toBe('my_program');
  });

  test('infers program name from class name when no argument', () => {
    const { ir } = parse(`
      @program
      class CounterProgram {}
    `);
    expect(ir?.name).toBe('counter_program');
  });

  test('extracts programId from object argument', () => {
    const { ir } = parse(`
      @program({ name: 'vault', programId: 'ABC123' })
      class VaultProgram {}
    `);
    expect(ir?.programId).toBe('ABC123');
  });

  test('errors when no @program class exists', () => {
    const { ir, diag } = parse(`class Foo {}`);
    expect(ir).toBeNull();
    expect(diag.hasErrors()).toBe(true);
    expect(diag.getErrors()[0].code).toBe('S001');
  });

  test('errors when multiple @program classes exist', () => {
    const { ir, diag } = parse(`
      @program('a')
      class A {}
      @program('b')
      class B {}
    `);
    expect(ir).toBeNull();
    expect(diag.hasErrors()).toBe(true);
    expect(diag.getErrors()[0].code).toBe('S002');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT PARSING
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser — @account classes', () => {
  test('parses account with primitive fields', () => {
    const { ir, diag } = parse(`
      @account
      class Counter {
        count: number;
        owner: PublicKey;
        active: boolean;
      }
      @program('p')
      class P {}
    `);
    expect(diag.hasErrors()).toBe(false);
    const acc = ir!.accounts.find((a) => a.name === 'Counter')!;
    expect(acc).toBeDefined();
    expect(acc.fields).toHaveLength(3);
    expect(acc.fields[0]).toMatchObject({ name: 'count', type: { kind: 'primitive', primitive: 'u64' } });
    expect(acc.fields[1]).toMatchObject({ name: 'owner', type: { kind: 'primitive', primitive: 'pubkey' } });
    expect(acc.fields[2]).toMatchObject({ name: 'active', type: { kind: 'primitive', primitive: 'bool' } });
  });

  test('computes account space (8 + field sizes)', () => {
    const { ir } = parse(`
      @account
      class Simple {
        count: number;   // u64 = 8
        flag: boolean;   // bool = 1
      }
      @program('p') class P {}
    `);
    const acc = ir!.accounts.find((a) => a.name === 'Simple')!;
    expect(acc.computedSpace).toBe(8 + 8 + 1); // discriminator + u64 + bool
  });

  test('errors on field without type annotation', () => {
    const { diag } = parse(`
      @account
      class Bad { x; }
      @program('p') class P {}
    `);
    expect(diag.hasErrors()).toBe(true);
    // S003 = MISSING_TYPE_ANNOTATION (more specific than T001 = UNKNOWN_TYPE)
    expect(diag.getErrors()[0].code).toBe('S003');
  });

  test('parses optional field type', () => {
    const { ir } = parse(`
      @account
      class Acc { value: Option<number>; }
      @program('p') class P {}
    `);
    const field = ir!.accounts[0].fields[0];
    expect(field.type.kind).toBe('option');
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// INSTRUCTION PARSING
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser — @instruction methods', () => {
  const counterSource = `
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

  test('extracts two instructions', () => {
    const { ir, diag } = parse(counterSource);
    expect(diag.hasErrors()).toBe(false);
    expect(ir!.instructions).toHaveLength(2);
    expect(ir!.instructions[0].name).toBe('initialize');
    expect(ir!.instructions[1].name).toBe('increment');
  });

  test('parses account refs correctly', () => {
    const { ir } = parse(counterSource);
    const init = ir!.instructions[0];
    expect(init.accountRefs).toHaveLength(2);
    expect(init.accountRefs[0].name).toBe('user');
    expect(init.accountRefs[0].accountType).toBe('SystemAccount');
    expect(init.accountRefs[1].name).toBe('counter');
    expect(init.accountRefs[1].accountType).toBe('CounterAccount');
  });

  test('parses @signer constraint', () => {
    const { ir } = parse(counterSource);
    const userRef = ir!.instructions[0].accountRefs[0];
    expect(findConstraint(userRef, 'signer')).toBeDefined();
  });

  test('parses @init constraint with options', () => {
    const { ir } = parse(counterSource);
    const counterRef = ir!.instructions[0].accountRefs[1];
    const initC = findConstraint(counterRef, 'init');
    expect(initC).toBeDefined();
    expect(initC!.payer).toBe('user');
    expect(initC!.space).toBe('auto');
  });

  test('parses @hasOne constraint', () => {
    const { ir } = parse(counterSource);
    const counterRef = ir!.instructions[1].accountRefs[1];
    const ho = findConstraint(counterRef, 'has_one');
    expect(ho).toBeDefined();
    expect(ho!.field).toBe('owner');
  });

  test('parses instruction body — assign statement', () => {
    const { ir } = parse(counterSource);
    const body = ir!.instructions[0].body;
    expect(body[0].kind).toBe('assign');
    if (body[0].kind === 'assign') {
      expect(body[0].target.kind).toBe('member');
      expect(body[0].value.kind).toBe('literal_num');
    }
  });

  test('parses += as safe_assign', () => {
    const { ir } = parse(counterSource);
    const body = ir!.instructions[1].body;
    expect(body[0].kind).toBe('safe_assign');
    if (body[0].kind === 'safe_assign') {
      expect(body[0].op).toBe('+');
    }
  });

  test('parses user.key() as key_of expression', () => {
    const { ir } = parse(counterSource);
    const body = ir!.instructions[0].body;
    const ownerAssign = body[1];
    expect(ownerAssign.kind).toBe('assign');
    if (ownerAssign.kind === 'assign') {
      expect(ownerAssign.value.kind).toBe('key_of');
      if (ownerAssign.value.kind === 'key_of') {
        expect(ownerAssign.value.accountName).toBe('user');
      }
    }
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PARAMETER PARSING
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser — non-account parameters', () => {
  test('distinguishes account params from value params', () => {
    const { ir } = parse(`
      @account
      class Vault { total: number; }
      @program('p')
      class P {
        @instruction
        static deposit(
          @signer authority: SystemAccount,
          @mutable vault: Vault,
          amount: number,
        ): void {}
      }
    `);
    const instr = ir!.instructions[0];
    expect(instr.accountRefs).toHaveLength(2);
    expect(instr.params).toHaveLength(1);
    expect(instr.params[0].name).toBe('amount');
    expect(instr.params[0].type).toMatchObject({ kind: 'primitive', primitive: 'u64' });
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// PDA PARSING
// ─────────────────────────────────────────────────────────────────────────────

describe('Parser — @pda constraints', () => {
  test('parses @pda with literal seed', () => {
    const { ir } = parse(`
      @account
      class VaultState { bump: number; }
      @program('p')
      class P {
        @instruction
        static init(
          @signer auth: SystemAccount,
          @mutable @init({ payer: 'auth', space: 'auto' })
          @pda(['vault'])
          vault: VaultState,
        ): void {}
      }
    `);
    const vaultRef = ir!.instructions[0].accountRefs[1];
    const pdaC = findConstraint(vaultRef, 'pda');
    expect(pdaC).toBeDefined();
    expect(pdaC!.seeds[0]).toMatchObject({ kind: 'literal', value: 'vault' });
  });
});
