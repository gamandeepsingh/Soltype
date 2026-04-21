#!/usr/bin/env node
/**
 * ts-anchor CLI
 *
 * npx ts-anchor build [file]   — compile a DSL file to Anchor Rust
 * npx ts-anchor check [file]   — type-check without emitting output
 * npx ts-anchor inspect [file] — dump IR to stdout (debug)
 */

import { Command } from 'commander';
import * as fs from 'fs';
import * as path from 'path';
import { Lexer } from '../compiler/lexer';
import { Parser } from '../compiler/parser';
import { SemanticAnalyzer } from '../compiler/semantic';
import { Optimizer } from '../compiler/optimizer';
import { RustGenerator } from '../generator/rust';
import {
  DiagnosticCollection,
  formatDiagnostics,
  formatSummary,
} from '../runtime/diagnostics';

const program = new Command();

program
  .name('ts-anchor')
  .description('TypeScript DSL → Anchor/Rust compiler for Solana programs')
  .version('0.1.0');

// ─────────────────────────────────────────────────────────────────────────────
// BUILD COMMAND
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('build [input]')
  .description('Compile a TypeScript DSL file to Anchor Rust')
  .option('-o, --out <dir>', 'Output directory', './output')
  .option('-v, --verbose', 'Print IR and diagnostics to stdout')
  .option('--no-optimize', 'Skip IR optimization pass')
  .option('--no-cargo', 'Skip Cargo.toml generation')
  .action(async (input: string | undefined, opts: BuildOpts) => {
    const filePath = resolveInputFile(input);
    if (!filePath) process.exit(1);

    const result = runCompiler(filePath, {
      verbose: opts.verbose ?? false,
      optimize: opts.optimize !== false,
    });

    if (!result) {
      process.exit(1);
    }

    // Write output files
    const outDir = path.resolve(opts.out ?? './output');
    fs.mkdirSync(outDir, { recursive: true });

    const libPath = path.join(outDir, 'lib.rs');
    fs.writeFileSync(libPath, result.program.content, 'utf-8');
    console.log(`  ✓  ${libPath}`);

    if (opts.cargo !== false) {
      const cargoPath = path.join(outDir, 'Cargo.toml');
      fs.writeFileSync(cargoPath, result.cargo.content, 'utf-8');
      console.log(`  ✓  ${cargoPath}`);

      const anchorPath = path.join(outDir, 'Anchor.toml');
      fs.writeFileSync(anchorPath, result.anchorToml.content, 'utf-8');
      console.log(`  ✓  ${anchorPath}`);
    }

    console.log('\nBuild successful.');
  });

// ─────────────────────────────────────────────────────────────────────────────
// CHECK COMMAND
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('check [input]')
  .description('Type-check and validate a DSL file without emitting output')
  .option('-v, --verbose', 'Print full diagnostic list')
  .action((input: string | undefined, opts: { verbose?: boolean }) => {
    const filePath = resolveInputFile(input);
    if (!filePath) process.exit(1);

    const result = runCompiler(filePath, { verbose: opts.verbose ?? false, optimize: false });
    if (!result) process.exit(1);
    console.log('No errors found.');
  });

// ─────────────────────────────────────────────────────────────────────────────
// INSPECT COMMAND (debug)
// ─────────────────────────────────────────────────────────────────────────────

program
  .command('inspect [input]')
  .description('Dump the IR to stdout (for debugging)')
  .option('--optimized', 'Show IR after optimization pass')
  .action((input: string | undefined, opts: { optimized?: boolean }) => {
    const filePath = resolveInputFile(input);
    if (!filePath) process.exit(1);

    const diagnostics = new DiagnosticCollection();
    const lexer = new Lexer(diagnostics);
    const parser = new Parser(diagnostics);
    const semantic = new SemanticAnalyzer(diagnostics);
    const optimizer = new Optimizer();

    const lex = lexer.lexFile(filePath);
    if (!lex || diagnostics.hasErrors()) {
      printDiagnostics(diagnostics);
      process.exit(1);
    }

    let ir = parser.parseFile(filePath);
    if (!ir || diagnostics.hasErrors()) {
      printDiagnostics(diagnostics);
      process.exit(1);
    }

    ir = semantic.analyze(ir);
    if (!ir || diagnostics.hasErrors()) {
      printDiagnostics(diagnostics);
      process.exit(1);
    }

    const output = opts.optimized ? optimizer.optimize(ir) : ir;
    console.log(JSON.stringify(output, null, 2));
  });

// ─────────────────────────────────────────────────────────────────────────────
// CORE PIPELINE
// ─────────────────────────────────────────────────────────────────────────────

interface CompilerOptions {
  verbose: boolean;
  optimize: boolean;
}

interface BuildOpts {
  out?: string;
  verbose?: boolean;
  optimize?: boolean;
  cargo?: boolean;
}

function runCompiler(filePath: string, opts: CompilerOptions) {
  const diagnostics = new DiagnosticCollection();

  if (opts.verbose) {
    console.log(`\nCompiling: ${filePath}\n`);
  }

  // Phase 1: Lex
  const lexer = new Lexer(diagnostics);
  const lex = lexer.lexFile(filePath);
  if (!lex || diagnostics.hasErrors()) {
    printDiagnostics(diagnostics);
    return null;
  }
  if (opts.verbose) console.log('[1/5] Lex      ✓');

  // Phase 2: Parse
  const parser = new Parser(diagnostics);
  let ir = parser.parseFile(filePath);
  if (!ir || diagnostics.hasErrors()) {
    printDiagnostics(diagnostics);
    return null;
  }
  if (opts.verbose) {
    console.log(`[2/5] Parse     ✓  (${ir.instructions.length} instructions, ${ir.accounts.length} accounts)`);
  }

  // Phase 3: Semantic Analysis
  const semantic = new SemanticAnalyzer(diagnostics);
  ir = semantic.analyze(ir);
  if (!ir || diagnostics.hasErrors()) {
    printDiagnostics(diagnostics);
    return null;
  }
  if (opts.verbose) console.log('[3/5] Semantic  ✓');

  // Phase 4: Optimize
  let finalIR = ir;
  if (opts.optimize) {
    const optimizer = new Optimizer();
    finalIR = optimizer.optimize(ir);
    if (opts.verbose) {
      const opt = finalIR as any;
      const removed = opt._removedDeadFields?.length ?? 0;
      console.log(`[4/5] Optimize  ✓  (removed ${removed} dead fields)`);
    }
  } else {
    if (opts.verbose) console.log('[4/5] Optimize  — (skipped)');
  }

  // Phase 5: Code Generation
  const generator = new RustGenerator();
  const result = generator.generate(finalIR);
  if (opts.verbose) console.log('[5/5] Codegen   ✓\n');

  // Print warnings (non-fatal diagnostics)
  if (diagnostics.getWarnings().length > 0) {
    printDiagnostics(diagnostics, 'warning');
  }

  return result;
}

// ─────────────────────────────────────────────────────────────────────────────
// UTILITIES
// ─────────────────────────────────────────────────────────────────────────────

function resolveInputFile(input: string | undefined): string | null {
  if (!input) {
    // Try to find a TS file in current directory
    const files = fs.readdirSync(process.cwd()).filter((f) => f.endsWith('.ts') && !f.endsWith('.d.ts'));
    if (files.length === 1) {
      return path.resolve(process.cwd(), files[0]);
    }
    console.error('Error: No input file specified. Usage: ts-anchor build <file.ts>');
    return null;
  }

  const resolved = path.resolve(process.cwd(), input);
  if (!fs.existsSync(resolved)) {
    console.error(`Error: File not found: ${resolved}`);
    return null;
  }
  return resolved;
}

function printDiagnostics(
  collection: DiagnosticCollection,
  filter?: 'error' | 'warning',
): void {
  const all = filter === 'warning'
    ? collection.getWarnings()
    : collection.getErrors().length > 0
      ? collection.getErrors()
      : collection.getAll();

  if (all.length > 0) {
    console.error('\n' + formatDiagnostics(all));
    console.error('\n' + formatSummary(collection));
  }
}

program.parse(process.argv);
