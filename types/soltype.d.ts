/**
 * Soltype — global ambient type declarations
 *
 * This file makes the Soltype DSL fully type-safe in your IDE with zero
 * imports. Add a `tsconfig.json` to your project that includes this file
 * (see examples/tsconfig.json), and all decorators and types will resolve.
 *
 * These declarations are erased at compile time — Soltype reads your
 * decorator structure, not the runtime values of these stubs.
 */

// ─────────────────────────────────────────────────────────────────────────────
// CLASS DECORATORS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Marks a class as a Solana on-chain account struct.
 * Each field becomes a typed field in the generated #[account] Rust struct.
 *
 * @example
 * @account
 * class Counter {
 *   count: number
 *   owner: Address
 * }
 */
declare function account(target: Function): void

/**
 * Marks a class as a Solana program.
 * Methods decorated with @ix become on-chain instructions.
 *
 * @param name  Program name (snake_case) — used as the Rust module name
 *
 * @example
 * @program("counter")
 * class CounterProgram { ... }
 */
declare function program(name: string): ClassDecorator
declare function program(options: { name: string; programId?: string }): ClassDecorator
declare function program(target: Function): void

// ─────────────────────────────────────────────────────────────────────────────
// METHOD DECORATORS
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Marks a method as a Solana instruction (short form).
 * Alias: @instruction
 *
 * @example
 * @ix
 * increment(@sign user: Wallet, @mut @auth("owner") counter: Counter) {
 *   counter.count += 1
 * }
 */
declare function ix(
  target: any,
  propertyKey: string,
  descriptor: PropertyDescriptor,
): PropertyDescriptor

/** Long form of @ix */
declare function instruction(
  target: any,
  propertyKey: string,
  descriptor: PropertyDescriptor,
): PropertyDescriptor

// ─────────────────────────────────────────────────────────────────────────────
// PARAMETER DECORATORS  (account constraints)
// ─────────────────────────────────────────────────────────────────────────────

/**
 * Requires the account to sign the transaction.
 * Short alias for @signer.
 *
 * @example
 * @ix
 * doSomething(@sign user: Wallet) { ... }
 */
declare function sign(
  target: Object,
  propertyKey: string | symbol,
  parameterIndex: number,
): void

/** Long form of @sign */
declare function signer(
  target: Object,
  propertyKey: string | symbol,
  parameterIndex: number,
): void

/**
 * Marks the account as writable (mutable).
 * Short alias for @mutable.
 *
 * @example
 * increment(@sign user: Wallet, @mut counter: Counter) { ... }
 */
declare function mut(
  target: Object,
  propertyKey: string | symbol,
  parameterIndex: number,
): void

/** Long form of @mut */
declare function mutable(
  target: Object,
  propertyKey: string | symbol,
  parameterIndex: number,
): void

/**
 * Creates a new account on-chain and pays rent from `payer`.
 * Short alias for `@mutable @init({ payer, space: 'auto' })`.
 *
 * @param payer  Name of the signer account that pays rent
 *
 * @example
 * @ix
 * initialize(@sign user: Wallet, @create("user") counter: Counter) { ... }
 */
declare function create(payer: string): ParameterDecorator

/**
 * Long form of @create — allows explicit space override.
 *
 * @example
 * @init({ payer: 'user', space: 128 })
 */
declare function init(options: { payer: string; space?: number | 'auto' }): ParameterDecorator

/**
 * Validates that `account.field` equals the signer's address.
 * Short alias for @hasOne.
 * Prevents unauthorized modifications — the program rejects the transaction
 * if the field doesn't match.
 *
 * @param field  Field on the account that must match the signer
 *
 * @example
 * increment(@sign user: Wallet, @mut @auth("owner") counter: Counter) { ... }
 */
declare function auth(field: string): ParameterDecorator

/** Long form of @auth */
declare function hasOne(field: string): ParameterDecorator

/**
 * Derives a PDA (Program Derived Address) for this account.
 * Short alias for @pda.
 *
 * @param seedList  Array of seed values (strings, account keys, or fields)
 *
 * @example
 * @seeds(["vault", user.address])
 * vault: VaultState
 */
declare function seeds(seedList: any[]): ParameterDecorator

/** Long form of @seeds */
declare function pda(seedList: any[]): ParameterDecorator

/**
 * Closes the account and sends the reclaimed rent lamports to `destination`.
 * Short alias for @close.
 *
 * @param destination  Name of the account to receive the rent lamports
 *
 * @example
 * deleteNote(@sign user: Wallet, @auth("author") @reclaim("user") note: Note) {}
 */
declare function reclaim(destination: string): ParameterDecorator

/** Long form of @reclaim */
declare function close(destination: string): ParameterDecorator

// ─────────────────────────────────────────────────────────────────────────────
// PRIMITIVE TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A Solana on-chain address (32-byte public key).
 * Maps to `Pubkey` in Rust / Anchor.
 *
 * Use `user.address` inside an instruction body to read a wallet's address.
 * Alias: PublicKey
 */
declare type Address = string & { readonly _soltype_brand: 'Address' }

/** Alias for Address */
declare type PublicKey = Address

// Explicit-size integer types (optional — `number` defaults to u64)
declare type u8   = number & { readonly _soltype_brand: 'u8' }
declare type u16  = number & { readonly _soltype_brand: 'u16' }
declare type u32  = number & { readonly _soltype_brand: 'u32' }
declare type u64  = number & { readonly _soltype_brand: 'u64' }
declare type u128 = number & { readonly _soltype_brand: 'u128' }
declare type i64  = number & { readonly _soltype_brand: 'i64' }

// ─────────────────────────────────────────────────────────────────────────────
// ACCOUNT TYPES
// ─────────────────────────────────────────────────────────────────────────────

/**
 * A wallet / signer account (native SOL account).
 * Maps to `SystemAccount<'info>` or `Signer<'info>` in Anchor, depending on
 * whether @sign is present.
 *
 * Use `user.address` inside instructions to read the wallet's public key.
 * Alias: SystemAccount
 */
declare class Wallet {
  /** The wallet's on-chain public key. Maps to `.key()` in Rust. */
  readonly address: Address
}

/** Long form of Wallet */
declare class SystemAccount {
  readonly address: Address
  key(): Address
}

/** An account whose data is not interpreted by the program. Use with care. */
declare class UncheckedAccount {
  readonly address: Address
}
