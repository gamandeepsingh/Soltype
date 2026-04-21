# ts-anchor

TypeScript DSL compiler for Solana Anchor programs.

`ts-anchor` compiles a restricted TypeScript DSL into production-ready Anchor Rust.

## Features

- Compiler pipeline: Lexer → Parser → Semantic → Optimizer → Rust codegen
- IR-first architecture with typed discriminated unions
- Compile-time security checks (mutability, PDA/signer conflicts, unchecked accounts, payer validation)
- Safe arithmetic lowering (`checked_add`, `checked_sub`, etc.)
- CLI commands for build, check, and IR inspection

## Installation

```bash
npm install
```

## Build the CLI

```bash
npm run build
```

## CLI Usage

Run in dev mode:

```bash
npm run dev -- <command> [file.ts] [options]
```

Or after build:

```bash
npx ts-anchor <command> [file.ts] [options]
```

### Commands

- `build [input]` — compile DSL to Anchor Rust
  - `-o, --out <dir>` output directory (default: `./output`)
  - `-v, --verbose` print pipeline details
  - `--no-optimize` skip optimization pass
  - `--no-cargo` skip generating `Cargo.toml` and `Anchor.toml`
- `check [input]` — type-check/validate without writing files
- `inspect [input]` — print IR JSON (`--optimized` for post-opt IR)

## Examples

Try included samples:

```bash
npm run dev -- build examples/counter.ts -o output/counter -v
npm run dev -- check examples/token_vault.ts
npm run dev -- inspect examples/counter.ts --optimized
```

## Scripts

- `npm run build` — compile TypeScript to `dist/`
- `npm run dev` — run CLI via `ts-node`
- `npm test` — run test suite
- `npm run test:coverage` — run coverage
- `npm run lint` — lint `src/**/*.ts`
- `npm run clean` — remove `dist/`

## Project Layout

- `src/compiler/` — lexer, parser, semantic analyzer, optimizer
- `src/compiler/ir/` — IR types and builders
- `src/generator/` — Anchor Rust generator
- `src/runtime/` — diagnostics and type mapping
- `src/cli/` — command-line entry point
- `examples/` — sample DSL programs
- `tests/` — parser/semantic/e2e/codegen tests

## License

MIT
