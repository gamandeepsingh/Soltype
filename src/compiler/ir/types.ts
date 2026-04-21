/**
 * Strongly-typed Intermediate Representation for the ts-anchor compiler.
 *
 * The IR is a pure, serializable data structure with no coupling to either
 * the TypeScript AST (input) or the generated Rust (output). All passes
 * (semantic, optimizer, codegen) operate exclusively on these types.
 *
 * Discriminated unions are used throughout so TypeScript narrows exhaustively.
 */

// ─────────────────────────────────────────────────────────────────────────────
// SOURCE LOCATIONS
// ─────────────────────────────────────────────────────────────────────────────

export interface SourceLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

// ─────────────────────────────────────────────────────────────────────────────
// TYPE SYSTEM
// ─────────────────────────────────────────────────────────────────────────────

export type PrimitiveKind =
  | 'u8' | 'u16' | 'u32' | 'u64' | 'u128'
  | 'i8' | 'i16' | 'i32' | 'i64' | 'i128'
  | 'bool'
  | 'pubkey'
  | 'string';

export type IRType =
  | { readonly kind: 'primitive'; readonly primitive: PrimitiveKind }
  | { readonly kind: 'array'; readonly elementType: IRType; readonly size: number }
  | { readonly kind: 'vec'; readonly elementType: IRType }
  | { readonly kind: 'option'; readonly innerType: IRType }
  | { readonly kind: 'account_ref'; readonly name: string }
  | { readonly kind: 'unknown' };

export const IRTypes = {
  u8: (): IRType => ({ kind: 'primitive', primitive: 'u8' }),
  u16: (): IRType => ({ kind: 'primitive', primitive: 'u16' }),
  u32: (): IRType => ({ kind: 'primitive', primitive: 'u32' }),
  u64: (): IRType => ({ kind: 'primitive', primitive: 'u64' }),
  u128: (): IRType => ({ kind: 'primitive', primitive: 'u128' }),
  i64: (): IRType => ({ kind: 'primitive', primitive: 'i64' }),
  bool: (): IRType => ({ kind: 'primitive', primitive: 'bool' }),
  pubkey: (): IRType => ({ kind: 'primitive', primitive: 'pubkey' }),
  string: (): IRType => ({ kind: 'primitive', primitive: 'string' }),
  array: (elementType: IRType, size: number): IRType => ({ kind: 'array', elementType, size }),
  vec: (elementType: IRType): IRType => ({ kind: 'vec', elementType }),
  option: (innerType: IRType): IRType => ({ kind: 'option', innerType }),
  accountRef: (name: string): IRType => ({ kind: 'account_ref', name }),
  unknown: (): IRType => ({ kind: 'unknown' }),
} as const;

export function isNumericType(t: IRType): boolean {
  if (t.kind !== 'primitive') return false;
  return ['u8','u16','u32','u64','u128','i8','i16','i32','i64','i128'].includes(t.primitive);
}

// ─────────────────────────────────────────────────────────────────────────────
// CONSTRAINTS
// ─────────────────────────────────────────────────────────────────────────────

export type SeedIR =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'account_key'; readonly accountName: string }
  | { readonly kind: 'account_field'; readonly accountName: string; readonly field: string }
  | { readonly kind: 'param'; readonly name: string };

export type ConstraintIR =
  | { readonly kind: 'signer' }
  | { readonly kind: 'mutable' }
  | { readonly kind: 'init'; readonly payer: string; readonly space: number | 'auto' }
  | { readonly kind: 'init_if_needed'; readonly payer: string; readonly space: number | 'auto' }
  | { readonly kind: 'pda'; readonly seeds: readonly SeedIR[]; readonly bump?: string }
  | { readonly kind: 'has_one'; readonly field: string; readonly target?: string }
  | { readonly kind: 'close'; readonly destination: string }
  | { readonly kind: 'address'; readonly address: string }
  | { readonly kind: 'owner'; readonly program: string };

// ─────────────────────────────────────────────────────────────────────────────
// EXPRESSIONS
// ─────────────────────────────────────────────────────────────────────────────

export type BinaryOp =
  | '+' | '-' | '*' | '/' | '%'
  | '==' | '!=' | '<' | '>' | '<=' | '>='
  | '&&' | '||';

export type ExprIR =
  | {
      readonly kind: 'literal_num';
      readonly value: number;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'literal_bool';
      readonly value: boolean;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'literal_str';
      readonly value: string;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'ident';
      readonly name: string;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'member';
      readonly object: ExprIR;
      readonly property: string;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'binary';
      readonly op: BinaryOp;
      readonly left: ExprIR;
      readonly right: ExprIR;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'call';
      readonly callee: ExprIR;
      readonly args: readonly ExprIR[];
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      // Specialized: account.key() — resolves to Pubkey at codegen time
      readonly kind: 'key_of';
      readonly accountName: string;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    }
  | {
      // Specialized: ctx.accounts.X.bump — PDA bump retrieval
      readonly kind: 'bump_of';
      readonly accountName: string;
      readonly resolvedType: IRType;
      readonly loc: SourceLocation;
    };

// ─────────────────────────────────────────────────────────────────────────────
// STATEMENTS
// ─────────────────────────────────────────────────────────────────────────────

export type StmtIR =
  | {
      readonly kind: 'assign';
      readonly target: ExprIR;
      readonly value: ExprIR;
      readonly loc: SourceLocation;
    }
  | {
      // Desugared from += / -= / *= / /= at semantic pass (safe math applied)
      readonly kind: 'safe_assign';
      readonly op: '+' | '-' | '*' | '/';
      readonly target: ExprIR;
      readonly value: ExprIR;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'if';
      readonly condition: ExprIR;
      readonly then: readonly StmtIR[];
      readonly else?: readonly StmtIR[];
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'return';
      readonly value?: ExprIR;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'require';
      readonly condition: ExprIR;
      readonly errorCode: string;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'emit';
      readonly eventName: string;
      readonly fields: ReadonlyArray<{ name: string; value: ExprIR }>;
      readonly loc: SourceLocation;
    }
  | {
      readonly kind: 'expr';
      readonly expr: ExprIR;
      readonly loc: SourceLocation;
    };

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT IR
// ─────────────────────────────────────────────────────────────────────────────

export interface FieldIR {
  readonly name: string;
  readonly type: IRType;
  readonly loc: SourceLocation;
}

export interface AccountIR {
  readonly name: string;
  readonly fields: readonly FieldIR[];
  readonly computedSpace: number;
  readonly loc: SourceLocation;
}

// ─────────────────────────────────────────────────────────────────────────────
// INSTRUCTION IR
// ─────────────────────────────────────────────────────────────────────────────

export interface AccountRefIR {
  readonly name: string;
  readonly accountType: string;
  readonly constraints: readonly ConstraintIR[];
  readonly loc: SourceLocation;
}

export interface ParamIR {
  readonly name: string;
  readonly type: IRType;
  readonly loc: SourceLocation;
}

export interface InstructionIR {
  readonly name: string;
  readonly accountRefs: readonly AccountRefIR[];
  readonly params: readonly ParamIR[];
  readonly body: readonly StmtIR[];
  readonly loc: SourceLocation;
}

// ─────────────────────────────────────────────────────────────────────────────
// EVENT IR (Advanced)
// ─────────────────────────────────────────────────────────────────────────────

export interface EventFieldIR {
  readonly name: string;
  readonly type: IRType;
}

export interface EventIR {
  readonly name: string;
  readonly fields: readonly EventFieldIR[];
  readonly loc: SourceLocation;
}

// ─────────────────────────────────────────────────────────────────────────────
// ERROR CODE IR
// ─────────────────────────────────────────────────────────────────────────────

export interface ErrorCodeIR {
  readonly name: string;
  readonly code: number;
  readonly message: string;
}

// ─────────────────────────────────────────────────────────────────────────────
// PROGRAM IR (Root)
// ─────────────────────────────────────────────────────────────────────────────

export interface ProgramIR {
  readonly name: string;
  readonly programId: string;
  readonly version: string;
  readonly accounts: readonly AccountIR[];
  readonly instructions: readonly InstructionIR[];
  readonly events: readonly EventIR[];
  readonly errors: readonly ErrorCodeIR[];
  readonly loc: SourceLocation;
}

// ─────────────────────────────────────────────────────────────────────────────
// OPTIMIZATION METADATA (attached post-optimizer pass)
// ─────────────────────────────────────────────────────────────────────────────

export interface OptimizedProgramIR extends ProgramIR {
  readonly _optimized: true;
  readonly _removedDeadFields: readonly string[];
  readonly _normalizedInstructions: readonly string[];
}
