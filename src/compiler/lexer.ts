/**
 * Lexer / Pre-processor phase.
 *
 * The TypeScript compiler (via ts-morph) handles actual tokenization.
 * This phase validates source-level invariants BEFORE parsing:
 *
 *   1. The file uses valid DSL imports
 *   2. No unsupported TypeScript constructs exist (async, generators, dynamic eval)
 *   3. The file encodes as UTF-8 without BOM
 *
 * Returns a LexResult that the parser consumes. Any LexError terminates
 * compilation before we touch the AST.
 */

import * as fs from 'fs';
import { DiagnosticCollection, DiagnosticCode } from '../runtime/diagnostics';

// ─────────────────────────────────────────────────────────────────────────────
// TYPES
// ─────────────────────────────────────────────────────────────────────────────

export interface LexResult {
  readonly source: string;
  readonly filePath: string;
  readonly detectedImports: readonly string[];
}

// Patterns that are forbidden in the DSL — lexed before AST parsing for fast fails
const FORBIDDEN_PATTERNS: Array<{ pattern: RegExp; message: string; code: string }> = [
  {
    pattern: /\basync\s+function|\basync\s*\(/,
    message: 'Async functions are not permitted in the DSL',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\bfunction\s*\*/,
    message: 'Generator functions are not permitted in the DSL',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\beval\s*\(/,
    message: '`eval` is forbidden — the DSL requires static analysis',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\bnew\s+Function\s*\(/,
    message: '`new Function(...)` is forbidden — the DSL requires static analysis',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\brequire\s*\(\s*(?!['"]ts-anchor)/,
    message: 'Dynamic `require()` is forbidden; use `import` from `ts-anchor`',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\bsetTimeout\b|\bsetInterval\b|\bPromise\b/,
    message: 'Timer and Promise APIs are not permitted in the DSL',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
  {
    pattern: /\bprocess\.\w+/,
    message: 'Node.js `process` API is not permitted in the DSL',
    code: DiagnosticCode.UNSUPPORTED_CONSTRUCT,
  },
];

const DSL_IMPORT_PATTERN = /from\s+['"]ts-anchor(?:\/[^'"]*)?['"]/;

// ─────────────────────────────────────────────────────────────────────────────
// ENTRY POINT
// ─────────────────────────────────────────────────────────────────────────────

export class Lexer {
  constructor(private readonly diagnostics: DiagnosticCollection) {}

  lexFile(filePath: string): LexResult | null {
    let raw: Buffer;
    try {
      raw = fs.readFileSync(filePath);
    } catch (e: unknown) {
      this.diagnostics.error('syntax', DiagnosticCode.UNSUPPORTED_CONSTRUCT, `Cannot read file: ${filePath}`, {
        hint: 'Ensure the file exists and is readable',
      });
      return null;
    }

    // Strip UTF-8 BOM if present
    let source = raw.toString('utf-8');
    if (source.charCodeAt(0) === 0xfeff) {
      source = source.slice(1);
    }

    return this.lexSource(source, filePath);
  }

  lexSource(source: string, filePath: string): LexResult | null {
    // Check for forbidden patterns (fast pre-scan)
    const lines = source.split('\n');
    for (const { pattern, message, code } of FORBIDDEN_PATTERNS) {
      const match = pattern.exec(source);
      if (match) {
        const offset = match.index;
        const lineNum = source.slice(0, offset).split('\n').length;
        const col = offset - source.lastIndexOf('\n', offset - 1) - 1;
        this.diagnostics.error('syntax', code, message, {
          location: { file: filePath, line: lineNum, column: col },
          hint: 'Rewrite using supported DSL constructs only',
        });
        return null;
      }
    }

    // Warn if no ts-anchor import found (non-fatal; file might use inline decorators)
    const detectedImports: string[] = [];
    for (const line of lines) {
      if (DSL_IMPORT_PATTERN.test(line)) {
        const m = line.match(/from\s+['"]([^'"]+)['"]/);
        if (m) detectedImports.push(m[1]);
      }
    }

    if (detectedImports.length === 0) {
      this.diagnostics.warning(
        'syntax',
        DiagnosticCode.MISSING_DSL_IMPORT,
        'No `ts-anchor` imports detected — decorators may not resolve correctly',
        { location: { file: filePath, line: 1, column: 0 } },
      );
    }

    return { source, filePath, detectedImports };
  }
}
