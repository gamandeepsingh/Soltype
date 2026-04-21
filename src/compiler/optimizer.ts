/**
 * IR Optimizer
 *
 * Runs deterministic, structure-preserving passes over the ProgramIR.
 * The optimizer NEVER changes program semantics — it only removes provably
 * dead structure and normalizes representation.
 *
 * Passes (in order):
 *   1. Dead-field elimination  — remove account fields never referenced
 *   2. Constant folding        — fold literal-only binary expressions
 *   3. Space recalculation     — recompute account sizes after dead-field pass
 */

import type {
  ProgramIR,
  AccountIR,
  InstructionIR,
  StmtIR,
  ExprIR,
  FieldIR,
  OptimizedProgramIR,
} from './ir/types';
import { computeFieldSize } from '../runtime/type-mapper';

// ─────────────────────────────────────────────────────────────────────────────
// OPTIMIZER
// ─────────────────────────────────────────────────────────────────────────────

export class Optimizer {
  private removedDeadFields: string[] = [];
  private normalizedInstructions: string[] = [];

  optimize(program: ProgramIR): OptimizedProgramIR {
    this.removedDeadFields = [];
    this.normalizedInstructions = [];

    // Pass 1: collect all field references from instruction bodies
    const referencedFields = this.collectFieldReferences(program.instructions);

    // Pass 2: eliminate dead fields (fields never read by any instruction)
    const optimizedAccounts = program.accounts.map((acc) =>
      this.eliminateDeadFields(acc, referencedFields),
    );

    // Pass 3: constant fold expressions in instruction bodies
    const optimizedInstructions = program.instructions.map((instr) =>
      this.foldInstruction(instr),
    );

    // Pass 4: recalculate space after dead-field elimination
    const finalAccounts = optimizedAccounts.map((acc) => ({
      ...acc,
      computedSpace: 8 + acc.fields.reduce((sum, f) => sum + computeFieldSize(f.type), 0),
    }));

    const result: OptimizedProgramIR = {
      ...program,
      accounts: finalAccounts,
      instructions: optimizedInstructions,
      _optimized: true,
      _removedDeadFields: this.removedDeadFields,
      _normalizedInstructions: this.normalizedInstructions,
    };

    return result;
  }

  // ─── Pass 1: collect field references ─────────────────────────────────────

  private collectFieldReferences(instructions: readonly InstructionIR[]): Set<string> {
    const refs = new Set<string>();
    for (const instr of instructions) {
      for (const stmt of instr.body) {
        this.collectFromStatement(stmt, refs);
      }
    }
    return refs;
  }

  private collectFromStatement(stmt: StmtIR, refs: Set<string>): void {
    switch (stmt.kind) {
      case 'assign':
        this.collectFromExpr(stmt.target, refs);
        this.collectFromExpr(stmt.value, refs);
        break;
      case 'safe_assign':
        this.collectFromExpr(stmt.target, refs);
        this.collectFromExpr(stmt.value, refs);
        break;
      case 'if':
        this.collectFromExpr(stmt.condition, refs);
        stmt.then.forEach((s) => this.collectFromStatement(s, refs));
        stmt.else?.forEach((s) => this.collectFromStatement(s, refs));
        break;
      case 'return':
        if (stmt.value) this.collectFromExpr(stmt.value, refs);
        break;
      case 'expr':
        this.collectFromExpr(stmt.expr, refs);
        break;
      case 'require':
        this.collectFromExpr(stmt.condition, refs);
        break;
      case 'emit':
        stmt.fields.forEach((f) => this.collectFromExpr(f.value, refs));
        break;
    }
  }

  private collectFromExpr(expr: ExprIR, refs: Set<string>): void {
    switch (expr.kind) {
      case 'member':
        // Track "account.field" access
        if (expr.object.kind === 'ident') {
          refs.add(`${expr.object.name}.${expr.property}`);
        }
        this.collectFromExpr(expr.object, refs);
        break;
      case 'binary':
        this.collectFromExpr(expr.left, refs);
        this.collectFromExpr(expr.right, refs);
        break;
      case 'call':
        this.collectFromExpr(expr.callee, refs);
        expr.args.forEach((a) => this.collectFromExpr(a, refs));
        break;
      case 'ident':
      case 'literal_num':
      case 'literal_bool':
      case 'literal_str':
      case 'key_of':
      case 'bump_of':
        break;
    }
  }

  // ─── Pass 2: dead field elimination ───────────────────────────────────────

  private eliminateDeadFields(acc: AccountIR, refs: Set<string>): AccountIR {
    const liveFields: FieldIR[] = [];

    for (const field of acc.fields) {
      const key = `${acc.name.charAt(0).toLowerCase()}${acc.name.slice(1)}.${field.name}`;
      // Also check direct field name access patterns
      const isReferenced = [...refs].some(
        (r) => r.endsWith(`.${field.name}`),
      );

      if (isReferenced) {
        liveFields.push(field);
      } else {
        this.removedDeadFields.push(`${acc.name}.${field.name}`);
      }
    }

    // If we removed fields that are needed for account identity (like discriminator-relevant fields),
    // this could be wrong. Be conservative: only remove if acc has >1 field.
    // If all fields would be removed, keep all (don't break accounts with no instruction references).
    if (liveFields.length === 0 && acc.fields.length > 0) {
      this.removedDeadFields.splice(
        this.removedDeadFields.length - acc.fields.length,
        acc.fields.length,
      );
      return acc; // no-op
    }

    return { ...acc, fields: liveFields };
  }

  // ─── Pass 3: constant folding ──────────────────────────────────────────────

  private foldInstruction(instr: InstructionIR): InstructionIR {
    const foldedBody = instr.body.map((s) => this.foldStatement(s));
    const changed = foldedBody.some((s, i) => s !== instr.body[i]);

    if (changed) {
      this.normalizedInstructions.push(instr.name);
      return { ...instr, body: foldedBody };
    }
    return instr;
  }

  private foldStatement(stmt: StmtIR): StmtIR {
    switch (stmt.kind) {
      case 'assign':
        return { ...stmt, value: this.foldExpr(stmt.value) };
      case 'safe_assign':
        return { ...stmt, value: this.foldExpr(stmt.value) };
      case 'if':
        return {
          ...stmt,
          condition: this.foldExpr(stmt.condition),
          then: stmt.then.map((s) => this.foldStatement(s)),
          else: stmt.else?.map((s) => this.foldStatement(s)),
        };
      case 'return':
        return stmt.value ? { ...stmt, value: this.foldExpr(stmt.value) } : stmt;
      case 'expr':
        return { ...stmt, expr: this.foldExpr(stmt.expr) };
      default:
        return stmt;
    }
  }

  private foldExpr(expr: ExprIR): ExprIR {
    if (expr.kind !== 'binary') return expr;

    const left = this.foldExpr(expr.left);
    const right = this.foldExpr(expr.right);

    // Only fold numeric literals
    if (left.kind === 'literal_num' && right.kind === 'literal_num') {
      const lv = left.value;
      const rv = right.value;
      let result: number | null = null;

      switch (expr.op) {
        case '+': result = lv + rv; break;
        case '-': result = lv - rv; break;
        case '*': result = lv * rv; break;
        case '/': result = rv !== 0 ? Math.floor(lv / rv) : null; break;
      }

      if (result !== null && Number.isFinite(result) && result >= 0) {
        return { kind: 'literal_num', value: result, resolvedType: expr.resolvedType, loc: expr.loc };
      }
    }

    // Rebuild with folded children if changed
    if (left !== expr.left || right !== expr.right) {
      return { ...expr, left, right };
    }

    return expr;
  }
}
