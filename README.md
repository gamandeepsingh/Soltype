# Soltype

**Write Solana programs in plain TypeScript. Get production Anchor/Rust.**

Soltype is a compiler that takes a minimal TypeScript DSL and produces
fully idiomatic, secure Anchor programs — checked arithmetic, signer
validation, PDA derivation, and account constraints all included.

No Rust knowledge required. No boilerplate. No imports.

---

## Install

```bash
npm install -g ts-anchor
```

---

## Your first program

Create `counter.ts`:

```typescript
@account
class Counter {
  count: number
  owner: Address
}

@program("counter")
class CounterProgram {

  @ix
  initialize(@sign user: Wallet, @create("user") counter: Counter) {
    counter.count = 0
    counter.owner = user.address
  }

  @ix
  increment(@sign user: Wallet, @mut @auth("owner") counter: Counter) {
    counter.count += 1
  }
}
```

Compile it:

```bash
ts-anchor build counter.ts
```

Output in `./output/`:

```
output/
  lib.rs       ← drop into your Anchor program's src/
  Cargo.toml
  Anchor.toml
```

---

## DSL → Rust: Side-by-Side Conversions

### 1. Account Definition

**Soltype**
```typescript
@account
class Counter {
  count: number
  owner: Address
}
```

**Generated Rust**
```rust
#[account]
#[derive(InitSpace)]
pub struct Counter {
    pub count: u64,
    pub owner: Pubkey,
}
```

---

### 2. Simple Instruction

**Soltype**
```typescript
@ix
increment(@sign user: Wallet, @mut @auth("owner") counter: Counter) {
  counter.count += 1
}
```

**Generated Rust**
```rust
pub fn increment(ctx: Context<Increment>) -> Result<()> {
    let counter = &mut ctx.accounts.counter;
    counter.count = counter.count
        .checked_add(1)
        .ok_or(error!(ErrorCode::Overflow))?;
    Ok(())
}

#[derive(Accounts)]
pub struct Increment<'info> {
    pub user: Signer<'info>,
    #[account(
        mut,
        has_one = owner,
    )]
    pub counter: Account<'info, Counter>,
}
```

`+=` is **automatically** compiled to `checked_add`. Overflow is impossible.

---

### 3. Creating an Account

**Soltype**
```typescript
@ix
initialize(@sign user: Wallet, @create("user") counter: Counter) {
  counter.count = 0
  counter.owner = user.address
}
```

**Generated Rust**
```rust
pub fn initialize(ctx: Context<Initialize>) -> Result<()> {
    let user_key = ctx.accounts.user.key();
    let counter = &mut ctx.accounts.counter;
    counter.count = 0;
    counter.owner = user_key;
    Ok(())
}

#[derive(Accounts)]
pub struct Initialize<'info> {
    #[account(mut)]
    pub user: Signer<'info>,
    #[account(
        init,
        payer = user,
        space = 8 + Counter::INIT_SPACE,
    )]
    pub counter: Account<'info, Counter>,
    pub system_program: Program<'info, System>,
}
```

`@create("user")` automatically:
- Adds the `init` constraint
- Sets the rent payer
- Calculates account space via `InitSpace`
- Injects `system_program` into the context struct

---

### 4. PDA Account

**Soltype**
```typescript
@ix
initialize(
  @sign authority: Wallet,
  @create("authority") @seeds(["vault"]) vault: Vault,
) {
  vault.authority = authority.address
}
```

**Generated Rust**
```rust
#[account(
    init,
    payer = authority,
    space = 8 + Vault::INIT_SPACE,
    seeds = [b"vault"],
    bump,
)]
pub vault: Account<'info, Vault>,
```

---

### 5. Close / Reclaim an Account

**Soltype**
```typescript
@ix
delete(@sign user: Wallet, @auth("author") @reclaim("user") note: Note) {}
```

**Generated Rust**
```rust
#[account(
    mut,
    has_one = author,
    close = user,
)]
pub note: Account<'info, Note>,
```

---

### 6. Instruction with Extra Parameters

**Soltype**
```typescript
@ix
deposit(
  @sign authority: Wallet,
  @mut @auth("authority") vault: Vault,
  amount: number,
) {
  vault.totalDeposited += amount
}
```

**Generated Rust**
```rust
pub fn deposit(ctx: Context<Deposit>, amount: u64) -> Result<()> {
    let vault = &mut ctx.accounts.vault;
    vault.total_deposited = vault.total_deposited
        .checked_add(amount)
        .ok_or(error!(ErrorCode::Overflow))?;
    Ok(())
}
```

Non-account parameters (like `amount: number`) automatically appear as
typed arguments in the generated Rust function signature.

---

## Type Map

| Soltype     | Rust / Anchor | Notes                    |
|-------------|---------------|--------------------------|
| `number`    | `u64`         | Default integer type     |
| `u8`        | `u8`          | Explicit small int       |
| `u32`       | `u32`         | Explicit medium int      |
| `i64`       | `i64`         | Signed integer           |
| `boolean`   | `bool`        |                          |
| `string`    | `String`      |                          |
| `Address`   | `Pubkey`      | 32-byte public key       |
| `T[]`       | `Vec<T>`      | Dynamic array            |
| `T[N]`      | `[T; N]`      | Fixed-size array         |
| `Option<T>` | `Option<T>`   | Optional field           |
| `Wallet`    | `SystemAccount` / `Signer` | Native SOL account |

---

## Decorator Reference

### Class decorators

| Decorator | Usage | Description |
|-----------|-------|-------------|
| `@account` | on class | Declares an on-chain account struct |
| `@program("name")` | on class | Declares the program entry point |

### Method decorators

| Decorator | Alias | Description |
|-----------|-------|-------------|
| `@ix` | `@instruction` | Marks a method as an on-chain instruction |

### Parameter decorators (account constraints)

| Short form | Long form | Generated Anchor constraint |
|------------|-----------|------------------------------|
| `@sign` | `@signer` | `Signer<'info>` |
| `@mut` | `@mutable` | `#[account(mut)]` |
| `@create("payer")` | `@init({payer})` | `init, payer = X, space = auto` |
| `@auth("field")` | `@hasOne("field")` | `has_one = field` |
| `@seeds([...])` | `@pda([...])` | `seeds = [...], bump` |
| `@reclaim("dest")` | `@close("dest")` | `close = dest` |

---

## Security — Enforced at Compile Time

Soltype rejects unsafe programs **before** generating any Rust:

```typescript
// ✗ This will not compile
@ix
bad(@sign user: Wallet, counter: Counter) {  // counter has no @mut
  counter.count = 10                          // writing to read-only account
}
```

```
Error [X001] (Security)
File: program.ts:5:3
Message: Attempted to mutate account 'counter' but it is not declared @mut
Hint: Add @mut to the 'counter' parameter in '@ix bad'
```

### What Soltype enforces automatically

| Rule | What it prevents |
|------|-----------------|
| `@mut` required to write | Unauthorized account mutation |
| `+=` → `checked_add` | Integer overflow / underflow |
| `-=` → `checked_sub` | Subtraction underflow |
| `@auth` field must exist | Typo'd ownership checks |
| `@create` payer must be in instruction | Missing rent payer |
| PDA accounts cannot be `@sign` | PDAs have no private keys |

---

## CLI

```bash
# Compile to Anchor Rust (outputs to ./output by default)
ts-anchor build counter.ts

# Custom output directory
ts-anchor build counter.ts --out ./programs/counter/src

# Check for errors without emitting output
ts-anchor check counter.ts

# Skip the optimizer pass
ts-anchor build counter.ts --no-optimize

# Dump the IR (useful for debugging compiler issues)
ts-anchor inspect counter.ts
ts-anchor inspect counter.ts --optimized

# Verbose output showing each compiler phase
ts-anchor build counter.ts --verbose
```

---

## IDE Setup

Add a `tsconfig.json` to your project folder for zero red squiggles in VS Code:

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "strict": false,
    "noEmit": true
  },
  "include": [
    "node_modules/ts-anchor/types/soltype.d.ts",
    "./**/*.ts"
  ]
}
```

All decorators (`@ix`, `@sign`, `@mut`, `@create`, ...) and types
(`Address`, `Wallet`) will resolve with full JSDoc hover documentation.

---

## Examples

| File | What it shows |
|------|---------------|
| [examples/notes.ts](examples/notes.ts) | Minimal: create + delete, 25 lines |
| [examples/counter.ts](examples/counter.ts) | Ownership guards, safe arithmetic |
| [examples/token_vault.ts](examples/token_vault.ts) | PDA, deposit/withdraw, close |

---

## Compiler Architecture

```
your-program.ts
  │
  ├─ Lexer       Blocks async, eval, generators before touching the AST
  │
  ├─ Parser      TypeScript AST → typed IR  (via ts-morph)
  │              Handles all decorators, expressions, body statements
  │
  ├─ Semantic    4-pass analysis:
  │              1. Type resolution
  │              2. Cross-reference validation (account types, payer names)
  │              3. Security audit (mutation, signer, PDA checks)
  │              4. Constraint combination validation
  │
  ├─ Optimizer   Dead field elimination, constant folding, space recalc
  │
  └─ Codegen     IR → lib.rs + Cargo.toml + Anchor.toml
                 Borrow-safe ordering, checked arithmetic, PDA seeds
```

The IR is a fully typed, serializable structure — no string templates are
used until the final codegen step, making every phase independently testable.
