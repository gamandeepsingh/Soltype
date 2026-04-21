/**
 * Parser: TypeScript AST → IR
 *
 * Uses ts-morph (TypeScript Compiler API wrapper) to navigate the AST.
 * Produces a ProgramIR without performing semantic validation — that is the
 * semantic analyzer's responsibility. The parser's only job is faithful
 * structural translation.
 *
 * Decorator protocol:
 *   Class:  @program(name?) / @account
 *   Method: @instruction
 *   Param:  @signer / @mutable / @init({payer, space?}) /
 *           @pda([seeds]) / @hasOne(field) / @close(dest)
 */

import {
  Project,
  SourceFile,
  ClassDeclaration,
  MethodDeclaration,
  ParameterDeclaration,
  PropertyDeclaration,
  Node,
  SyntaxKind,
  Expression,
  Statement,
  ObjectLiteralExpression,
  ArrayLiteralExpression,
  Decorator,
  BinaryExpression,
  PropertyAccessExpression,
  CallExpression,
  IfStatement,
} from 'ts-morph';

import type {
  ProgramIR,
  AccountIR,
  InstructionIR,
  AccountRefIR,
  ConstraintIR,
  FieldIR,
  ParamIR,
  StmtIR,
  ExprIR,
  SeedIR,
  IRType,
  SourceLocation,
} from './ir/types';
import { IRTypes, isNumericType } from './ir/types';
import {
  buildProgramIR,
  buildAccountIR,
  buildFieldIR,
  buildInstructionIR,
  buildAccountRefIR,
  buildLiteralNum,
  buildLiteralBool,
  buildLiteralStr,
  buildMember,
  buildKeyOf,
  buildAssign,
  buildSafeAssign,
} from './ir/builders';
import { DiagnosticCollection, DiagnosticCode } from '../runtime/diagnostics';
import { mapTSTypeToIR, SYSTEM_ACCOUNT_TYPES, canonicalAccountType, toSnakeCase } from '../runtime/type-mapper';

// ─────────────────────────────────────────────────────────────────────────────
// PARSER CLASS
// ─────────────────────────────────────────────────────────────────────────────

export class Parser {
  private readonly project: Project;

  constructor(private readonly diagnostics: DiagnosticCollection) {
    this.project = new Project({
      compilerOptions: {
        experimentalDecorators: true,
        emitDecoratorMetadata: true,
        strict: false, // We do our own strict checking
        allowJs: false,
        noEmit: true,
      },
      useInMemoryFileSystem: false,
      skipAddingFilesFromTsConfig: true,
    });
  }

  parseFile(filePath: string): ProgramIR | null {
    const sf = this.project.addSourceFileAtPath(filePath);
    return this.parseSourceFile(sf, filePath);
  }

  parseSource(source: string, fileName = 'input.ts'): ProgramIR | null {
    const sf = this.project.createSourceFile(fileName, source, { overwrite: true });
    return this.parseSourceFile(sf, fileName);
  }

  // ─── Internal ─────────────────────────────────────────────────────────────

  private parseSourceFile(sf: SourceFile, file: string): ProgramIR | null {
    const classes = sf.getClasses();
    const programClasses = classes.filter((c) => this.hasDecorator(c, 'program'));
    const accountClasses = classes.filter((c) => this.hasDecorator(c, 'account'));

    if (programClasses.length === 0) {
      this.diagnostics.error('syntax', DiagnosticCode.NO_PROGRAM_CLASS,
        'No @program class found in source file', {
          location: { file, line: 1, column: 0 },
          hint: 'Add @program("my_program") to your main class',
        });
      return null;
    }

    if (programClasses.length > 1) {
      this.diagnostics.error('syntax', DiagnosticCode.MULTIPLE_PROGRAM_CLASSES,
        `Found ${programClasses.length} @program classes; only one is allowed per file`, {
          location: nodeLocation(programClasses[1], file),
          hint: 'Split multiple programs into separate files',
        });
      return null;
    }

    const programClass = programClasses[0];
    const programName = this.extractProgramName(programClass, file);
    const programId = this.extractProgramId(programClass);

    const accounts = accountClasses
      .map((c) => this.parseAccountClass(c, file))
      .filter((a): a is AccountIR => a !== null);

    const instructions = this.parseInstructions(programClass, file);

    if (this.diagnostics.hasErrors()) return null;

    return buildProgramIR({
      name: programName,
      programId,
      accounts,
      instructions,
      loc: nodeLocation(programClass, file),
    });
  }

  // ─── Program name / id ────────────────────────────────────────────────────

  private extractProgramName(cls: ClassDeclaration, file: string): string {
    const dec = cls.getDecorator('program');
    if (!dec) return toSnakeCase(cls.getName() ?? 'my_program');

    const args = dec.getArguments();
    if (args.length === 0) return toSnakeCase(cls.getName() ?? 'my_program');

    const first = args[0];
    if (first.getKind() === SyntaxKind.StringLiteral) {
      return (first as any).getLiteralValue();
    }
    if (first.getKind() === SyntaxKind.ObjectLiteralExpression) {
      const obj = first as ObjectLiteralExpression;
      const nameProp = obj.getProperty('name');
      if (nameProp && Node.isPropertyAssignment(nameProp)) {
        const init = nameProp.getInitializer();
        if (init && init.getKind() === SyntaxKind.StringLiteral) {
          return (init as any).getLiteralValue();
        }
      }
    }

    return toSnakeCase(cls.getName() ?? 'my_program');
  }

  private extractProgramId(cls: ClassDeclaration): string {
    const dec = cls.getDecorator('program');
    if (!dec) return '11111111111111111111111111111111';
    const args = dec.getArguments();
    if (args.length === 0) return '11111111111111111111111111111111';
    const first = args[0];
    if (first.getKind() === SyntaxKind.ObjectLiteralExpression) {
      const obj = first as ObjectLiteralExpression;
      const idProp = obj.getProperty('programId');
      if (idProp && Node.isPropertyAssignment(idProp)) {
        const init = idProp.getInitializer();
        if (init && init.getKind() === SyntaxKind.StringLiteral) {
          return (init as any).getLiteralValue();
        }
      }
    }
    return '11111111111111111111111111111111';
  }

  // ─── Account class ────────────────────────────────────────────────────────

  private parseAccountClass(cls: ClassDeclaration, file: string): AccountIR | null {
    const name = cls.getName();
    if (!name) {
      this.diagnostics.error('syntax', DiagnosticCode.NO_PROGRAM_CLASS,
        'Anonymous @account class is not allowed', { location: nodeLocation(cls, file) });
      return null;
    }

    const fields: FieldIR[] = [];
    let hasError = false;

    for (const prop of cls.getProperties()) {
      const field = this.parseAccountField(prop, file);
      if (!field) { hasError = true; continue; }
      fields.push(field);
    }

    if (hasError) return null;
    return buildAccountIR({ name, fields, loc: nodeLocation(cls, file) });
  }

  private parseAccountField(prop: PropertyDeclaration, file: string): FieldIR | null {
    const name = prop.getName();
    const typeNode = prop.getTypeNode();

    if (!typeNode) {
      this.diagnostics.error('type', DiagnosticCode.MISSING_TYPE_ANNOTATION,
        `Account field '${name}' must have an explicit type annotation`, {
          location: nodeLocation(prop, file),
          hint: `Add a type: ${name}: number;`,
        });
      return null;
    }

    const tsType = typeNode.getText().trim();
    const irType = mapTSTypeToIR(tsType);

    if (!irType) {
      this.diagnostics.error('type', DiagnosticCode.UNSUPPORTED_TYPE,
        `Unsupported type '${tsType}' for account field '${name}'`, {
          location: nodeLocation(prop, file),
          hint: 'Supported: number, boolean, PublicKey, u8..u128, i64, string, T[], Option<T>',
        });
      return null;
    }

    return buildFieldIR(name, irType, nodeLocation(prop, file));
  }

  // ─── Instructions ─────────────────────────────────────────────────────────

  private parseInstructions(cls: ClassDeclaration, file: string): InstructionIR[] {
    // Support both @instruction (verbose) and @ix (short Soltype alias)
    const methods = cls.getMethods().filter(
      (m) => this.hasDecorator(m, 'instruction') || this.hasDecorator(m, 'ix'),
    );

    if (methods.length === 0) {
      this.diagnostics.warning('semantic', DiagnosticCode.DUPLICATE_INSTRUCTION,
        '@program class has no @instruction methods — the program will be empty', {
          location: nodeLocation(cls, file),
        });
    }

    return methods
      .map((m) => this.parseInstruction(m, file))
      .filter((i): i is InstructionIR => i !== null);
  }

  private parseInstruction(method: MethodDeclaration, file: string): InstructionIR | null {
    const name = method.getName();
    const accountRefs: AccountRefIR[] = [];
    const params: ParamIR[] = [];

    for (const param of method.getParameters()) {
      const pName = param.getName();
      const typeNode = param.getTypeNode();
      const tsType = typeNode?.getText().trim() ?? 'unknown';

      const irType = mapTSTypeToIR(tsType);
      const isAccountType = irType?.kind === 'account_ref' || SYSTEM_ACCOUNT_TYPES.has(tsType);

      if (isAccountType) {
        const constraints = this.parseParamConstraints(param, file);
        accountRefs.push(buildAccountRefIR({
          name: pName,
          accountType: canonicalAccountType(tsType), // Wallet → SystemAccount etc.
          constraints,
          loc: nodeLocation(param, file),
        }));
      } else {
        if (!irType) {
          this.diagnostics.error('type', DiagnosticCode.UNSUPPORTED_TYPE,
            `Unsupported parameter type '${tsType}' for '${pName}'`, {
              location: nodeLocation(param, file),
            });
          continue;
        }
        params.push({ name: pName, type: irType, loc: nodeLocation(param, file) });
      }
    }

    const accountNames = new Set(accountRefs.map((a) => a.name));
    const body = this.parseMethodBody(method, file, accountNames);

    return buildInstructionIR({ name, accountRefs, params, body, loc: nodeLocation(method, file) });
  }

  // ─── Constraints ──────────────────────────────────────────────────────────

  private parseParamConstraints(param: ParameterDeclaration, file: string): ConstraintIR[] {
    const constraints: ConstraintIR[] = [];

    for (const dec of param.getDecorators()) {
      const c = this.parseConstraintDecorator(dec, file);
      if (c) constraints.push(c);
    }

    return constraints;
  }

  private parseConstraintDecorator(dec: Decorator, file: string): ConstraintIR | null {
    const name = dec.getName();
    const args = dec.getArguments();

    switch (name) {
      // ── Verbose names (full) ──────────────────────────────────────────────
      case 'signer':
      case 'sign':          // Soltype short alias
        return { kind: 'signer' };

      case 'mutable':
      case 'mut':           // Soltype short alias
        return { kind: 'mutable' };

      case 'init': {
        const opts = this.extractInitOptions(args);
        return { kind: 'init', payer: opts.payer, space: opts.space };
      }

      // @create("payer") — Soltype short alias for @mutable @init({ payer })
      // Accepts a plain string: @create("user") is equivalent to
      //   @mutable @init({ payer: 'user', space: 'auto' })
      case 'create': {
        const payer = args.length > 0
          ? (stringLiteralValue(args[0]) ?? args[0].getText().replace(/['"]/g, ''))
          : 'payer';
        return { kind: 'init', payer, space: 'auto' };
      }

      case 'initIfNeeded': {
        const opts = this.extractInitOptions(args);
        return { kind: 'init_if_needed', payer: opts.payer, space: opts.space };
      }

      case 'pda':
      case 'seeds': {       // Soltype alias: @seeds(['vault', user.key()])
        const seeds = this.extractPDASeeds(args, file);
        const bump = this.extractBump(args);
        return { kind: 'pda', seeds, bump };
      }

      case 'hasOne':
      case 'auth': {        // Soltype short alias: @auth("owner")
        if (args.length === 0) {
          this.diagnostics.error('semantic', DiagnosticCode.INVALID_DECORATOR_ARGS,
            `@${name} requires a field name argument`, { location: nodeLocation(dec, file) });
          return null;
        }
        const field = stringLiteralValue(args[0]) ?? args[0].getText().replace(/['"]/g, '');
        const target = args.length > 1 ? (stringLiteralValue(args[1]) ?? undefined) : undefined;
        return { kind: 'has_one', field, target };
      }

      case 'close':
      case 'reclaim': {     // Soltype alias: @reclaim("user")
        if (args.length === 0) {
          this.diagnostics.error('semantic', DiagnosticCode.INVALID_DECORATOR_ARGS,
            `@${name} requires a destination account name`, { location: nodeLocation(dec, file) });
          return null;
        }
        const dest = stringLiteralValue(args[0]) ?? args[0].getText().replace(/['"]/g, '');
        return { kind: 'close', destination: dest };
      }

      case 'address':
      case 'program': {     // Soltype alias: @program("address") on params
        if (args.length === 0) return null;
        const addr = stringLiteralValue(args[0]) ?? args[0].getText().replace(/['"]/g, '');
        return { kind: 'address', address: addr };
      }

      default:
        this.diagnostics.warning('semantic', DiagnosticCode.UNSUPPORTED_CONSTRUCT,
          `Unknown constraint decorator '@${name}'`, {
            location: nodeLocation(dec, file),
            hint: 'Soltype: @sign @mut @create("payer") @auth("field") @seeds([...]) @reclaim("dest")',
          });
        return null;
    }
  }

  private extractInitOptions(args: Node[]): { payer: string; space: number | 'auto' } {
    if (args.length === 0) return { payer: 'payer', space: 'auto' };

    const first = args[0];
    if (first.getKind() === SyntaxKind.ObjectLiteralExpression) {
      const obj = first as ObjectLiteralExpression;
      const payerProp = obj.getProperty('payer');
      const spaceProp = obj.getProperty('space');

      const payer = payerProp && Node.isPropertyAssignment(payerProp)
        ? stringLiteralValue(payerProp.getInitializer()!) ?? 'payer'
        : 'payer';

      const spaceNode = spaceProp && Node.isPropertyAssignment(spaceProp)
        ? spaceProp.getInitializer()
        : undefined;
      const space = spaceNode
        ? (spaceNode.getKind() === SyntaxKind.NumericLiteral
            ? parseInt(spaceNode.getText(), 10)
            : 'auto')
        : 'auto';

      return { payer, space };
    }

    return { payer: 'payer', space: 'auto' };
  }

  private extractPDASeeds(args: Node[], file: string): SeedIR[] {
    if (args.length === 0) return [];

    const first = args[0];
    if (first.getKind() !== SyntaxKind.ArrayLiteralExpression) return [];

    const arr = first as ArrayLiteralExpression;
    const seeds: SeedIR[] = [];

    for (const el of arr.getElements()) {
      if (el.getKind() === SyntaxKind.StringLiteral) {
        seeds.push({ kind: 'literal', value: (el as any).getLiteralValue() });
      } else if (el.getKind() === SyntaxKind.PropertyAccessExpression) {
        const pae = el as PropertyAccessExpression;
        const objText = pae.getExpression().getText();
        const field = pae.getName();
        seeds.push({ kind: 'account_field', accountName: objText, field });
      } else if (el.getKind() === SyntaxKind.CallExpression) {
        const ce = el as CallExpression;
        const expr = ce.getExpression();
        if (expr.getKind() === SyntaxKind.PropertyAccessExpression) {
          const pae = expr as PropertyAccessExpression;
          if (pae.getName() === 'key' || pae.getName() === 'toBuffer') {
            seeds.push({ kind: 'account_key', accountName: pae.getExpression().getText() });
          }
        }
      } else {
        seeds.push({ kind: 'param', name: el.getText() });
      }
    }

    return seeds;
  }

  private extractBump(args: Node[]): string | undefined {
    if (args.length < 2) return undefined;
    const second = args[1];
    if (second.getKind() === SyntaxKind.ObjectLiteralExpression) {
      const obj = second as ObjectLiteralExpression;
      const bumpProp = obj.getProperty('bump');
      if (bumpProp && Node.isPropertyAssignment(bumpProp)) {
        return bumpProp.getInitializer()?.getText().replace(/['"]/g, '');
      }
    }
    return undefined;
  }

  // ─── Method body ──────────────────────────────────────────────────────────

  private parseMethodBody(
    method: MethodDeclaration,
    file: string,
    accountNames: Set<string>,
  ): StmtIR[] {
    const body = method.getBody();
    if (!body) return [];
    return (body as any)
      .getStatements()
      .map((s: Statement) => this.parseStatement(s, file, accountNames))
      .filter((s: StmtIR | null): s is StmtIR => s !== null);
  }

  private parseStatement(
    stmt: Statement,
    file: string,
    accountNames: Set<string>,
  ): StmtIR | null {
    const loc = nodeLocation(stmt, file);

    switch (stmt.getKind()) {
      case SyntaxKind.ExpressionStatement: {
        const expr = (stmt as any).getExpression() as Expression;
        return this.parseExprStatement(expr, loc, file, accountNames);
      }

      case SyntaxKind.ReturnStatement: {
        const retExpr = (stmt as any).getExpression?.() as Expression | undefined;
        const value = retExpr ? this.parseExpression(retExpr, file, accountNames) ?? undefined : undefined;
        return { kind: 'return', value, loc };
      }

      case SyntaxKind.IfStatement: {
        const ifStmt = stmt as unknown as IfStatement;
        const condition = this.parseExpression(ifStmt.getExpression(), file, accountNames);
        if (!condition) return null;

        const thenBlock = this.parseStatementOrBlock(ifStmt.getThenStatement(), file, accountNames);
        const elseStatement = ifStmt.getElseStatement();
        const elseBlock = elseStatement
          ? this.parseStatementOrBlock(elseStatement, file, accountNames)
          : undefined;

        return { kind: 'if', condition, then: thenBlock, else: elseBlock, loc };
      }

      default:
        this.diagnostics.warning('semantic', DiagnosticCode.UNSUPPORTED_CONSTRUCT,
          `Unsupported statement kind '${stmt.getKindName()}' — skipped`, {
            location: loc,
            hint: 'Supported: assignments, if/else, return statements',
          });
        return null;
    }
  }

  private parseExprStatement(
    expr: Expression,
    loc: SourceLocation,
    file: string,
    accountNames: Set<string>,
  ): StmtIR | null {
    if (expr.getKind() !== SyntaxKind.BinaryExpression) {
      const irExpr = this.parseExpression(expr, file, accountNames);
      if (!irExpr) return null;
      return { kind: 'expr', expr: irExpr, loc };
    }

    const binExpr = expr as BinaryExpression;
    const op = binExpr.getOperatorToken().getText();

    if (op === '=') {
      const target = this.parseExpression(binExpr.getLeft(), file, accountNames);
      const value = this.parseExpression(binExpr.getRight(), file, accountNames);
      if (!target || !value) return null;
      return buildAssign(target, value, loc);
    }

    // Augmented assignments: +=, -=, *=, /=
    const augOps: Record<string, '+' | '-' | '*' | '/'> = {
      '+=': '+', '-=': '-', '*=': '*', '/=': '/',
    };
    if (op in augOps) {
      const target = this.parseExpression(binExpr.getLeft(), file, accountNames);
      const value = this.parseExpression(binExpr.getRight(), file, accountNames);
      if (!target || !value) return null;
      // Desugar to safe_assign — numeric overflow protection applied at semantic pass
      return buildSafeAssign(augOps[op], target, value, loc);
    }

    const irExpr = this.parseExpression(expr, file, accountNames);
    if (!irExpr) return null;
    return { kind: 'expr', expr: irExpr, loc };
  }

  private parseStatementOrBlock(
    node: Statement,
    file: string,
    accountNames: Set<string>,
  ): StmtIR[] {
    if (node.getKind() === SyntaxKind.Block) {
      return (node as any)
        .getStatements()
        .map((s: Statement) => this.parseStatement(s, file, accountNames))
        .filter((s: StmtIR | null): s is StmtIR => s !== null);
    }
    const s = this.parseStatement(node, file, accountNames);
    return s ? [s] : [];
  }

  // ─── Expressions ──────────────────────────────────────────────────────────

  private parseExpression(
    expr: Expression,
    file: string,
    accountNames: Set<string>,
  ): ExprIR | null {
    const loc = nodeLocation(expr, file);

    switch (expr.getKind()) {
      case SyntaxKind.NumericLiteral:
        return buildLiteralNum(Number((expr as any).getLiteralValue()), loc);

      case SyntaxKind.TrueKeyword:
        return buildLiteralBool(true, loc);

      case SyntaxKind.FalseKeyword:
        return buildLiteralBool(false, loc);

      case SyntaxKind.StringLiteral:
        return buildLiteralStr((expr as any).getLiteralValue(), loc);

      case SyntaxKind.Identifier: {
        const name = expr.getText();
        return { kind: 'ident', name, resolvedType: IRTypes.unknown(), loc };
      }

      case SyntaxKind.PropertyAccessExpression: {
        const pae = expr as PropertyAccessExpression;
        const property = pae.getName();
        const objText = pae.getExpression().getText();

        // user.address where 'user' is an account → key_of(user)
        // Soltype alias for user.key()
        if (property === 'address' && accountNames.has(objText)) {
          return buildKeyOf(objText, loc);
        }

        const obj = this.parseExpression(pae.getExpression(), file, accountNames);
        if (!obj) return null;
        return buildMember(obj, property, loc);
      }

      case SyntaxKind.CallExpression: {
        const ce = expr as CallExpression;
        const calleeExpr = ce.getExpression();

        // Detect X.key() where X is an account → key_of(X)
        if (calleeExpr.getKind() === SyntaxKind.PropertyAccessExpression) {
          const pae = calleeExpr as PropertyAccessExpression;
          if (pae.getName() === 'key' || pae.getName() === 'key()') {
            const objText = pae.getExpression().getText();
            if (accountNames.has(objText)) {
              return buildKeyOf(objText, loc);
            }
          }
        }

        const callee = this.parseExpression(calleeExpr, file, accountNames);
        if (!callee) return null;
        const args = ce
          .getArguments()
          .map((a) => this.parseExpression(a as Expression, file, accountNames))
          .filter((a): a is ExprIR => a !== null);

        return { kind: 'call', callee, args, resolvedType: IRTypes.unknown(), loc };
      }

      case SyntaxKind.BinaryExpression: {
        const be = expr as BinaryExpression;
        const op = be.getOperatorToken().getText() as any;
        const left = this.parseExpression(be.getLeft(), file, accountNames);
        const right = this.parseExpression(be.getRight(), file, accountNames);
        if (!left || !right) return null;
        return { kind: 'binary', op, left, right, resolvedType: IRTypes.unknown(), loc };
      }

      case SyntaxKind.ParenthesizedExpression:
        return this.parseExpression((expr as any).getExpression(), file, accountNames);

      default:
        this.diagnostics.warning('semantic', DiagnosticCode.UNSUPPORTED_CONSTRUCT,
          `Unsupported expression '${expr.getKindName()}'`, { location: loc });
        return null;
    }
  }

  // ─── Utility ──────────────────────────────────────────────────────────────

  private hasDecorator(
    node: ClassDeclaration | MethodDeclaration,
    name: string,
  ): boolean {
    return node.getDecorators().some((d) => d.getName() === name);
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function nodeLocation(node: Node, file: string): SourceLocation {
  const lineNum = node.getStartLineNumber();
  let column = 0;
  try {
    // Access the underlying TypeScript compiler's SourceFile for line starts
    const tsSourceFile = (node.getSourceFile() as any).compilerNode;
    const lineStarts: number[] = tsSourceFile.getLineStarts();
    column = node.getStart() - (lineStarts[lineNum - 1] ?? 0);
  } catch {
    // fallback: column unknown
  }
  return { file, line: lineNum, column };
}

function stringLiteralValue(node: Node): string | null {
  if (node.getKind() === SyntaxKind.StringLiteral) {
    return (node as any).getLiteralValue();
  }
  return null;
}
