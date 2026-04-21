/**
 * Validated builder functions for constructing IR nodes.
 * All builders return readonly IR objects; mutation is not permitted post-construction.
 */

import type {
  AccountIR,
  AccountRefIR,
  ConstraintIR,
  ErrorCodeIR,
  EventIR,
  ExprIR,
  FieldIR,
  InstructionIR,
  IRType,
  ParamIR,
  ProgramIR,
  SourceLocation,
  StmtIR,
} from './types';
import { IRTypes } from './types';
import { computeFieldSize } from '../../runtime/type-mapper';

const PLACEHOLDER_LOC: SourceLocation = { file: '<builtin>', line: 0, column: 0 };

export function buildProgramIR(opts: {
  name: string;
  programId?: string;
  version?: string;
  accounts: AccountIR[];
  instructions: InstructionIR[];
  events?: EventIR[];
  errors?: ErrorCodeIR[];
  loc: SourceLocation;
}): ProgramIR {
  return {
    name: opts.name,
    programId: opts.programId ?? '11111111111111111111111111111111',
    version: opts.version ?? '0.1.0',
    accounts: opts.accounts,
    instructions: opts.instructions,
    events: opts.events ?? [],
    errors: [
      { name: 'Overflow', code: 6000, message: 'Arithmetic overflow' },
      { name: 'Underflow', code: 6001, message: 'Arithmetic underflow' },
      { name: 'InvalidOwner', code: 6002, message: 'Invalid account owner' },
      ...(opts.errors ?? []),
    ],
    loc: opts.loc,
  };
}

export function buildAccountIR(opts: {
  name: string;
  fields: FieldIR[];
  loc: SourceLocation;
}): AccountIR {
  const fieldSpace = opts.fields.reduce((sum, f) => sum + computeFieldSize(f.type), 0);
  return {
    name: opts.name,
    fields: opts.fields,
    computedSpace: 8 + fieldSpace, // 8-byte discriminator
    loc: opts.loc,
  };
}

export function buildFieldIR(name: string, type: IRType, loc: SourceLocation): FieldIR {
  return { name, type, loc };
}

export function buildInstructionIR(opts: {
  name: string;
  accountRefs: AccountRefIR[];
  params: ParamIR[];
  body: StmtIR[];
  loc: SourceLocation;
}): InstructionIR {
  return {
    name: opts.name,
    accountRefs: opts.accountRefs,
    params: opts.params,
    body: opts.body,
    loc: opts.loc,
  };
}

export function buildAccountRefIR(opts: {
  name: string;
  accountType: string;
  constraints: ConstraintIR[];
  loc: SourceLocation;
}): AccountRefIR {
  return {
    name: opts.name,
    accountType: opts.accountType,
    constraints: opts.constraints,
    loc: opts.loc,
  };
}

export function buildLiteralNum(value: number, loc: SourceLocation): ExprIR {
  return { kind: 'literal_num', value, resolvedType: IRTypes.u64(), loc };
}

export function buildLiteralBool(value: boolean, loc: SourceLocation): ExprIR {
  return { kind: 'literal_bool', value, resolvedType: IRTypes.bool(), loc };
}

export function buildLiteralStr(value: string, loc: SourceLocation): ExprIR {
  return { kind: 'literal_str', value, resolvedType: IRTypes.string(), loc };
}

export function buildMember(object: ExprIR, property: string, loc: SourceLocation): ExprIR {
  return { kind: 'member', object, property, resolvedType: IRTypes.unknown(), loc };
}

export function buildKeyOf(accountName: string, loc: SourceLocation): ExprIR {
  return { kind: 'key_of', accountName, resolvedType: IRTypes.pubkey(), loc };
}

export function buildAssign(target: ExprIR, value: ExprIR, loc: SourceLocation): StmtIR {
  return { kind: 'assign', target, value, loc };
}

export function buildSafeAssign(
  op: '+' | '-' | '*' | '/',
  target: ExprIR,
  value: ExprIR,
  loc: SourceLocation,
): StmtIR {
  return { kind: 'safe_assign', op, target, value, loc };
}

export function buildRequire(
  condition: ExprIR,
  errorCode: string,
  loc: SourceLocation,
): StmtIR {
  return { kind: 'require', condition, errorCode, loc };
}
