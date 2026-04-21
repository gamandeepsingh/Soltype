/**
 * Bidirectional type mapping between the DSL type system and Rust/Anchor types.
 *
 * DSL types are a strict subset of TypeScript's type system with explicit
 * mappings to Rust primitives. Any type not in this map is a compile error.
 */

import type { IRType, PrimitiveKind } from '../compiler/ir/types';
import { IRTypes } from '../compiler/ir/types';

// ─────────────────────────────────────────────────────────────────────────────
// DSL → IR TYPE MAPPING
// ─────────────────────────────────────────────────────────────────────────────

/** Well-known DSL type names and their IR equivalents. */
const TS_TO_IR: Record<string, IRType> = {
  // TypeScript builtins → Solana-safe equivalents
  number: IRTypes.u64(),
  boolean: IRTypes.bool(),
  string: IRTypes.string(),

  // Explicit sizing types (DSL extensions)
  u8: IRTypes.u8(),
  u16: IRTypes.u16(),
  u32: IRTypes.u32(),
  u64: IRTypes.u64(),
  u128: IRTypes.u128(),
  i64: IRTypes.i64(),

  // Solana-specific (both full names and short aliases)
  PublicKey: IRTypes.pubkey(),
  Pubkey: IRTypes.pubkey(),
  Address: IRTypes.pubkey(), // Soltype alias — more intuitive than PublicKey

  // void → no return
  void: { kind: 'primitive', primitive: 'bool' }, // handled specially
};

/** System account types that do NOT become custom #[account] structs. */
export const SYSTEM_ACCOUNT_TYPES = new Set([
  'SystemAccount',
  'Wallet',           // Soltype alias for SystemAccount
  'UncheckedAccount',
  'Signer',
  'TokenAccount',
  'AssociatedTokenAccount',
  'Mint',
]);

/** Map Soltype friendly type names to canonical Anchor type names. */
export function canonicalAccountType(t: string): string {
  if (t === 'Wallet') return 'SystemAccount';
  return t;
}

export function mapTSTypeToIR(tsType: string): IRType | null {
  const trimmed = tsType.trim();

  // Direct map
  if (trimmed in TS_TO_IR) return TS_TO_IR[trimmed];

  // Array<T> or T[]
  const arrayBracketMatch = trimmed.match(/^(.+)\[(\d+)\]$/);
  if (arrayBracketMatch) {
    const elementType = mapTSTypeToIR(arrayBracketMatch[1]);
    const size = parseInt(arrayBracketMatch[2], 10);
    if (elementType) return IRTypes.array(elementType, size);
  }

  const arrayGenericMatch = trimmed.match(/^Array<(.+)>$/);
  if (arrayGenericMatch) {
    const elementType = mapTSTypeToIR(arrayGenericMatch[1]);
    if (elementType) return IRTypes.vec(elementType);
  }

  // Option<T>
  const optionMatch = trimmed.match(/^Option<(.+)>$/) || trimmed.match(/^(.+)\s*\|?\s*null$/) || trimmed.match(/^(.+)\s*\|?\s*undefined$/);
  if (optionMatch) {
    const innerType = mapTSTypeToIR(optionMatch[1].trim());
    if (innerType) return IRTypes.option(innerType);
  }

  // Unknown type — treated as account reference; semantic pass validates existence
  return IRTypes.accountRef(trimmed);
}

export function isSupportedDSLType(tsType: string): boolean {
  return mapTSTypeToIR(tsType) !== null;
}

// ─────────────────────────────────────────────────────────────────────────────
// IR → RUST TYPE MAPPING
// ─────────────────────────────────────────────────────────────────────────────

export function mapIRTypeToRust(type: IRType): string {
  switch (type.kind) {
    case 'primitive':
      return mapPrimitiveToRust(type.primitive);
    case 'array':
      return `[${mapIRTypeToRust(type.elementType)}; ${type.size}]`;
    case 'vec':
      return `Vec<${mapIRTypeToRust(type.elementType)}>`;
    case 'option':
      return `Option<${mapIRTypeToRust(type.innerType)}>`;
    case 'account_ref':
      return type.name;
    case 'unknown':
      return 'u64';
  }
}

function mapPrimitiveToRust(p: PrimitiveKind): string {
  switch (p) {
    case 'pubkey': return 'Pubkey';
    case 'string': return 'String';
    case 'u8': return 'u8';
    case 'u16': return 'u16';
    case 'u32': return 'u32';
    case 'u64': return 'u64';
    case 'u128': return 'u128';
    case 'i8': return 'i8';
    case 'i16': return 'i16';
    case 'i32': return 'i32';
    case 'i64': return 'i64';
    case 'i128': return 'i128';
    case 'bool': return 'bool';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SPACE COMPUTATION
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Compute the on-chain storage size (bytes) for an IR type.
 * Used to generate the `space` argument for `#[account(init, ...)]`.
 */
export function computeFieldSize(type: IRType): number {
  switch (type.kind) {
    case 'primitive':
      return primitiveByteSize(type.primitive);
    case 'array':
      return computeFieldSize(type.elementType) * type.size;
    case 'vec':
      return 4; // 4-byte length prefix; variable data not counted statically
    case 'option':
      return 1 + computeFieldSize(type.innerType);
    case 'account_ref':
      return 32; // Pubkey size as conservative fallback
    case 'unknown':
      return 8;
  }
}

function primitiveByteSize(p: PrimitiveKind): number {
  switch (p) {
    case 'u8':
    case 'i8':
    case 'bool':
      return 1;
    case 'u16':
    case 'i16':
      return 2;
    case 'u32':
    case 'i32':
      return 4;
    case 'u64':
    case 'i64':
      return 8;
    case 'u128':
    case 'i128':
      return 16;
    case 'pubkey':
      return 32;
    case 'string':
      return 4; // length prefix only; dynamic string not statically sized
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SAFE ARITHMETIC MAPPING
// ─────────────────────────────────────────────────────────────────────────────

export function safeArithOp(op: '+' | '-' | '*' | '/'): string {
  switch (op) {
    case '+': return 'checked_add';
    case '-': return 'checked_sub';
    case '*': return 'checked_mul';
    case '/': return 'checked_div';
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// IDENTIFIER CONVERSION
// ─────────────────────────────────────────────────────────────────────────────

export function toSnakeCase(s: string): string {
  return s
    .replace(/([A-Z])/g, (_, c: string, i: number) => (i === 0 ? c : `_${c}`))
    .toLowerCase()
    .replace(/^_/, '');
}

export function toPascalCase(s: string): string {
  return s
    .split('_')
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join('');
}
