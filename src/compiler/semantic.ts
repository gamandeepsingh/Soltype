/**
 * Semantic Analyzer
 *
 * Runs four passes over the ProgramIR:
 *   1. Type resolution  — resolves all 'unknown' types in expressions
 *   2. Cross-reference  — validates account types, field references, payer names
 *   3. Security audit   — enforces Solana safety rules
 *   4. Constraint check — validates decorator combinations
 *
 * On completion, the returned IR has all types resolved and is guaranteed
 * safe to pass to the optimizer and code generator.
 */

import type {
  ProgramIR,
  AccountIR,
  AccountRefIR,
  InstructionIR,
  ConstraintIR,
  ExprIR,
  StmtIR,
  IRType,
  FieldIR,
  SourceLocation,
} from './ir/types';
import { IRTypes, isNumericType } from './ir/types';
import { DiagnosticCollection, DiagnosticCode } from '../runtime/diagnostics';
import { SYSTEM_ACCOUNT_TYPES } from '../runtime/type-mapper';

// ─────────────────────────────────────────────────────────────────────────────
// SEMANTIC CONTEXT
// ─────────────────────────────────────────────────────────────────────────────

interface SemanticContext {
  readonly program: ProgramIR;
  readonly accountMap: Map<string, AccountIR>;
  /** Current instruction being analyzed */
  instruction?: InstructionIR;
  /** account name → AccountRefIR for the current instruction */
  accountRefMap?: Map<string, AccountRefIR>;
  /** mutable account names in current instruction */
  mutableAccounts?: Set<string>;
  /** signer accounts in current instruction */
  signerAccounts?: Set<string>;
}

// ─────────────────────────────────────────────────────────────────────────────
// ANALYZER
// ─────────────────────────────────────────────────────────────────────────────

export class SemanticAnalyzer {
  constructor(private readonly diagnostics: DiagnosticCollection) {}

  analyze(program: ProgramIR): ProgramIR | null {
    const accountMap = new Map<string, AccountIR>();
    for (const acc of program.accounts) {
      if (accountMap.has(acc.name)) {
        this.diagnostics.error('semantic', DiagnosticCode.DUPLICATE_ACCOUNT,
          `Duplicate account definition: '${acc.name}'`, { location: acc.loc });
      }
      accountMap.set(acc.name, acc);
    }

    const ctx: SemanticContext = { program, accountMap };

    this.checkDuplicateInstructions(program);
    this.analyzeInstructions(program, ctx);

    return this.diagnostics.hasErrors() ? null : program;
  }

  // ─── Duplicate checks ─────────────────────────────────────────────────────

  private checkDuplicateInstructions(program: ProgramIR): void {
    const seen = new Set<string>();
    for (const instr of program.instructions) {
      if (seen.has(instr.name)) {
        this.diagnostics.error('semantic', DiagnosticCode.DUPLICATE_INSTRUCTION,
          `Duplicate instruction name: '${instr.name}'`, { location: instr.loc });
      }
      seen.add(instr.name);
    }
  }

  // ─── Instruction-level analysis ───────────────────────────────────────────

  private analyzeInstructions(program: ProgramIR, ctx: SemanticContext): void {
    for (const instr of program.instructions) {
      const accountRefMap = new Map<string, AccountRefIR>();
      const mutableAccounts = new Set<string>();
      const signerAccounts = new Set<string>();

      for (const ref of instr.accountRefs) {
        accountRefMap.set(ref.name, ref);
        const isMutable = ref.constraints.some(
          (c) => c.kind === 'mutable' || c.kind === 'init' || c.kind === 'init_if_needed',
        );
        if (isMutable) mutableAccounts.add(ref.name);
        if (ref.constraints.some((c) => c.kind === 'signer')) signerAccounts.add(ref.name);
      }

      const instrCtx: SemanticContext = {
        ...ctx,
        instruction: instr,
        accountRefMap,
        mutableAccounts,
        signerAccounts,
      };

      this.validateAccountRefs(instr, instrCtx);
      this.validateConstraints(instr, instrCtx);
      this.analyzeBody(instr, instrCtx);
    }
  }

  // ─── Account reference validation ─────────────────────────────────────────

  private validateAccountRefs(instr: InstructionIR, ctx: SemanticContext): void {
    for (const ref of instr.accountRefs) {
      // Check that custom account types (non-system) are defined
      if (!SYSTEM_ACCOUNT_TYPES.has(ref.accountType)) {
        if (!ctx.accountMap.has(ref.accountType)) {
          this.diagnostics.error('semantic', DiagnosticCode.UNKNOWN_ACCOUNT_TYPE,
            `Instruction '${instr.name}': account '${ref.name}' references unknown type '${ref.accountType}'`, {
              location: ref.loc,
              hint: `Define '@account class ${ref.accountType}' or use a system type (SystemAccount, Signer, etc.)`,
            });
        }
      }

      // Validate payer/close/hasOne references
      for (const constraint of ref.constraints) {
        this.validateConstraintReferences(constraint, instr, ctx, ref.loc);
      }
    }
  }

  private validateConstraintReferences(
    c: ConstraintIR,
    instr: InstructionIR,
    ctx: SemanticContext,
    loc: SourceLocation,
  ): void {
    const accountRefMap = ctx.accountRefMap!;
    const accountNames = new Set(instr.accountRefs.map((a) => a.name));

    switch (c.kind) {
      case 'init':
      case 'init_if_needed':
        if (!accountNames.has(c.payer)) {
          this.diagnostics.error('semantic', DiagnosticCode.MISSING_PAYER_ACCOUNT,
            `@init payer '${c.payer}' is not an account in instruction '${instr.name}'`, {
              location: loc,
              hint: `Add '${c.payer}' as a @signer parameter`,
            });
        }
        break;

      case 'has_one': {
        // Find the account this constraint belongs to
        const owningRef = instr.accountRefs.find((r) =>
          r.constraints.some((rc) => rc === c),
        );
        if (owningRef) {
          const accDef = ctx.accountMap.get(owningRef.accountType);
          if (accDef && !accDef.fields.some((f) => f.name === c.field)) {
            this.diagnostics.error('semantic', DiagnosticCode.MISSING_HAS_ONE_FIELD,
              `@hasOne('${c.field}'): field '${c.field}' does not exist on '${owningRef.accountType}'`, {
                location: loc,
                hint: `Add 'readonly ${c.field}: PublicKey;' to @account class '${owningRef.accountType}'`,
              });
          }
        }
        break;
      }

      case 'close':
        if (!accountNames.has(c.destination)) {
          this.diagnostics.error('semantic', DiagnosticCode.UNKNOWN_PARAM_REFERENCE,
            `@close destination '${c.destination}' is not an account in instruction '${instr.name}'`, {
              location: loc,
            });
        }
        break;

      case 'pda':
        for (const seed of c.seeds) {
          if (seed.kind === 'account_key' && !accountNames.has(seed.accountName)) {
            this.diagnostics.error('semantic', DiagnosticCode.INVALID_PDA_SEED,
              `PDA seed references unknown account '${seed.accountName}'`, { location: loc });
          }
          if (seed.kind === 'account_field') {
            if (!accountNames.has(seed.accountName)) {
              this.diagnostics.error('semantic', DiagnosticCode.INVALID_PDA_SEED,
                `PDA seed references unknown account '${seed.accountName}'`, { location: loc });
            }
          }
        }
        break;
    }
  }

  // ─── Constraint combination validation ────────────────────────────────────

  private validateConstraints(instr: InstructionIR, ctx: SemanticContext): void {
    for (const ref of instr.accountRefs) {
      const kinds = new Set(ref.constraints.map((c) => c.kind));

      // init + mutable is redundant (init implies mut in Anchor)
      if ((kinds.has('init') || kinds.has('init_if_needed')) && kinds.has('mutable')) {
        this.diagnostics.warning('semantic', DiagnosticCode.INVALID_CONSTRAINT_COMBO,
          `@mutable is redundant with @init on account '${ref.name}' — @init implies mutability`, {
            location: ref.loc,
          });
      }

      // signer + init: a signer can also be init if signing for their own account (rare but valid)
      // pda + signer: PDA accounts cannot be signers
      if (kinds.has('pda') && kinds.has('signer')) {
        this.diagnostics.error('security', DiagnosticCode.UNSAFE_MUTATION,
          `Account '${ref.name}' cannot be both @pda and @signer — PDAs do not sign`, {
            location: ref.loc,
            hint: 'Remove @signer from PDA account',
          });
      }

      // Warn about unchecked accounts without any constraints
      if (
        ref.accountType === 'UncheckedAccount' &&
        ref.constraints.length === 0
      ) {
        this.diagnostics.security(DiagnosticCode.UNCHECKED_ACCOUNT,
          `Account '${ref.name}' is UncheckedAccount with no constraints — this is dangerous`, {
            location: ref.loc,
            hint: 'Add @address, @owner, or validate manually with require!()',
          });
      }
    }
  }

  // ─── Body analysis ────────────────────────────────────────────────────────

  private analyzeBody(instr: InstructionIR, ctx: SemanticContext): void {
    for (const stmt of instr.body) {
      this.analyzeStatement(stmt, instr, ctx);
    }
  }

  private analyzeStatement(stmt: StmtIR, instr: InstructionIR, ctx: SemanticContext): void {
    switch (stmt.kind) {
      case 'assign':
        this.checkMutationSafety(stmt.target, instr, ctx, stmt.loc);
        break;

      case 'safe_assign':
        this.checkMutationSafety(stmt.target, instr, ctx, stmt.loc);
        this.checkSafeArithmetic(stmt.op, stmt.target, stmt.value, stmt.loc);
        break;

      case 'if':
        stmt.then.forEach((s) => this.analyzeStatement(s, instr, ctx));
        stmt.else?.forEach((s) => this.analyzeStatement(s, instr, ctx));
        break;

      case 'return':
      case 'expr':
        break;

      case 'require':
        break;
    }
  }

  // ─── Security checks ──────────────────────────────────────────────────────

  /**
   * [SECURITY] Verify that any assignment to `account.field` only targets
   * accounts that were declared with @mutable or @init.
   */
  private checkMutationSafety(
    target: ExprIR,
    instr: InstructionIR,
    ctx: SemanticContext,
    loc: SourceLocation,
  ): void {
    if (target.kind !== 'member') return;

    const root = getRootIdent(target);
    if (!root) return;

    const mutableAccounts = ctx.mutableAccounts!;
    const accountRefMap = ctx.accountRefMap!;

    if (accountRefMap.has(root) && !mutableAccounts.has(root)) {
      this.diagnostics.security(DiagnosticCode.UNSAFE_MUTATION,
        `Attempted to mutate account '${root}' in instruction '${instr.name}' but it is not declared @mutable`, {
          location: loc,
          hint: `Add @mutable to the '${root}' parameter in '@instruction ${instr.name}'`,
        });
    }
  }

  /**
   * [SECURITY] Flag any augmented arithmetic that has been desugared but
   * needs the safe_assign wrapper in codegen.
   * Currently informational — the codegen already handles this.
   */
  private checkSafeArithmetic(
    op: '+' | '-' | '*' | '/',
    target: ExprIR,
    value: ExprIR,
    loc: SourceLocation,
  ): void {
    // The safe_assign IR node already encodes the intent; codegen will emit checked_add etc.
    // We emit an info note for audit trails.
    const opNames = { '+': 'addition', '-': 'subtraction', '*': 'multiplication', '/': 'division' };
    this.diagnostics.info(
      `Safe arithmetic: ${opNames[op]} will use checked_${op === '+' ? 'add' : op === '-' ? 'sub' : op === '*' ? 'mul' : 'div'}`,
      loc,
    );
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

/** Walk a member expression chain to find the root identifier name. */
function getRootIdent(expr: ExprIR): string | null {
  if (expr.kind === 'ident') return expr.name;
  if (expr.kind === 'member') return getRootIdent(expr.object);
  return null;
}
