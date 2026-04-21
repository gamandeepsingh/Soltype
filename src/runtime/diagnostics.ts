/**
 * Compiler-grade diagnostic system.
 *
 * Diagnostics are emitted during all compiler phases and collected centrally.
 * They carry source locations, categories, and structured error codes so that
 * tooling (CLI, LSP, tests) can present them in a uniform format.
 */

export type DiagnosticCategory = 'syntax' | 'type' | 'semantic' | 'security' | 'info';
export type DiagnosticSeverity = 'error' | 'warning' | 'info' | 'hint';

export interface DiagnosticLocation {
  readonly file: string;
  readonly line: number;
  readonly column: number;
  readonly endLine?: number;
  readonly endColumn?: number;
}

export interface Diagnostic {
  readonly id: string;
  readonly category: DiagnosticCategory;
  readonly severity: DiagnosticSeverity;
  readonly code: string;
  readonly message: string;
  readonly location?: DiagnosticLocation;
  readonly hint?: string;
  readonly relatedInfo?: ReadonlyArray<{ message: string; location?: DiagnosticLocation }>;
}

// ─────────────────────────────────────────────────────────────────────────────
// DIAGNOSTIC CODES
// ─────────────────────────────────────────────────────────────────────────────

export const DiagnosticCode = {
  // Syntax errors (S)
  NO_PROGRAM_CLASS: 'S001',
  MULTIPLE_PROGRAM_CLASSES: 'S002',
  MISSING_TYPE_ANNOTATION: 'S003',
  UNSUPPORTED_CONSTRUCT: 'S004',
  INVALID_DECORATOR_ARGS: 'S005',
  MISSING_DSL_IMPORT: 'S006',

  // Type errors (T)
  UNKNOWN_TYPE: 'T001',
  INCOMPATIBLE_TYPES: 'T002',
  UNSUPPORTED_TYPE: 'T003',
  INVALID_FIELD_TYPE: 'T004',

  // Semantic errors (E)
  UNKNOWN_ACCOUNT_TYPE: 'E001',
  UNKNOWN_PARAM_REFERENCE: 'E002',
  MISSING_PAYER_ACCOUNT: 'E003',
  MISSING_HAS_ONE_FIELD: 'E004',
  INVALID_PDA_SEED: 'E005',
  MISSING_SYSTEM_PROGRAM: 'E006',
  DUPLICATE_INSTRUCTION: 'E007',
  DUPLICATE_ACCOUNT: 'E008',
  UNREACHABLE_CODE: 'E009',
  INVALID_CONSTRAINT_COMBO: 'E010',

  // Security violations (X)
  UNSAFE_MUTATION: 'X001',
  MISSING_SIGNER: 'X002',
  UNSAFE_ARITHMETIC: 'X003',
  UNCHECKED_ACCOUNT: 'X004',
  PDA_MISMATCH: 'X005',
  REENTRANCY_RISK: 'X006',
  UNVALIDATED_ACCOUNT: 'X007',
} as const;

export type DiagnosticCodeKey = keyof typeof DiagnosticCode;

// ─────────────────────────────────────────────────────────────────────────────
// COLLECTION
// ─────────────────────────────────────────────────────────────────────────────

let _nextId = 1;

export class DiagnosticCollection {
  private readonly _diagnostics: Diagnostic[] = [];

  emit(diagnostic: Omit<Diagnostic, 'id'>): void {
    this._diagnostics.push({ ...diagnostic, id: `d${_nextId++}` });
  }

  error(
    category: DiagnosticCategory,
    code: string,
    message: string,
    opts?: {
      location?: DiagnosticLocation;
      hint?: string;
      relatedInfo?: Diagnostic['relatedInfo'];
    },
  ): void {
    this.emit({ category, severity: 'error', code, message, ...opts });
  }

  security(
    code: string,
    message: string,
    opts?: { location?: DiagnosticLocation; hint?: string },
  ): void {
    this.emit({ category: 'security', severity: 'error', code, message, ...opts });
  }

  warning(
    category: DiagnosticCategory,
    code: string,
    message: string,
    opts?: { location?: DiagnosticLocation; hint?: string },
  ): void {
    this.emit({ category, severity: 'warning', code, message, ...opts });
  }

  info(message: string, location?: DiagnosticLocation): void {
    this.emit({ category: 'info', severity: 'info', code: 'I000', message, location });
  }

  hasErrors(): boolean {
    return this._diagnostics.some((d) => d.severity === 'error');
  }

  getAll(): readonly Diagnostic[] {
    return this._diagnostics;
  }

  getErrors(): readonly Diagnostic[] {
    return this._diagnostics.filter((d) => d.severity === 'error');
  }

  getWarnings(): readonly Diagnostic[] {
    return this._diagnostics.filter((d) => d.severity === 'warning');
  }

  count(): number {
    return this._diagnostics.length;
  }

  clear(): void {
    this._diagnostics.length = 0;
  }

  merge(other: DiagnosticCollection): void {
    for (const d of other.getAll()) {
      this._diagnostics.push(d);
    }
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// FORMATTING
// ─────────────────────────────────────────────────────────────────────────────

const SEVERITY_LABEL: Record<DiagnosticSeverity, string> = {
  error: 'Error',
  warning: 'Warning',
  info: 'Info',
  hint: 'Hint',
};

const CATEGORY_PREFIX: Record<DiagnosticCategory, string> = {
  syntax: 'Syntax',
  type: 'Type',
  semantic: 'Semantic',
  security: 'Security',
  info: 'Info',
};

export function formatDiagnostic(d: Diagnostic, useColor = false): string {
  const lines: string[] = [];

  const label = `${SEVERITY_LABEL[d.severity]} [${d.code}] (${CATEGORY_PREFIX[d.category]})`;
  lines.push(label);

  if (d.location) {
    const { file, line, column } = d.location;
    lines.push(`File: ${file}:${line}:${column}`);
  }

  lines.push(`Message: ${d.message}`);

  if (d.hint) {
    lines.push(`Hint: ${d.hint}`);
  }

  if (d.relatedInfo?.length) {
    for (const info of d.relatedInfo) {
      const loc = info.location
        ? ` (${info.location.file}:${info.location.line})`
        : '';
      lines.push(`  Note: ${info.message}${loc}`);
    }
  }

  return lines.join('\n');
}

export function formatDiagnostics(
  diagnostics: readonly Diagnostic[],
  useColor = false,
): string {
  if (diagnostics.length === 0) return '';
  return diagnostics.map((d) => formatDiagnostic(d, useColor)).join('\n\n');
}

export function formatSummary(collection: DiagnosticCollection): string {
  const errors = collection.getErrors().length;
  const warnings = collection.getWarnings().length;
  const parts: string[] = [];
  if (errors > 0) parts.push(`${errors} error${errors !== 1 ? 's' : ''}`);
  if (warnings > 0) parts.push(`${warnings} warning${warnings !== 1 ? 's' : ''}`);
  return parts.length > 0 ? parts.join(', ') : 'No issues found';
}
