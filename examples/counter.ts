/**
 * Counter Program — DSL Example
 *
 * Demonstrates:
 *   - @program decorator with explicit name
 *   - @account with typed fields
 *   - @instruction with @signer + @mutable + @init constraints
 *   - @hasOne for ownership validation
 *   - Safe arithmetic (counter.count += 1 → checked_add)
 *   - key_of resolution (user.key() → ctx.accounts.user.key())
 */

import { program, account, instruction } from 'ts-anchor';
import { signer, mutable, init, hasOne } from 'ts-anchor/constraints';
import { PublicKey } from 'ts-anchor/types';

// ─── Accounts ───────────────────────────────────────────────────────────────

@account
class CounterAccount {
  count: number;       // → u64
  owner: PublicKey;    // → Pubkey
  bump: number;        // → u64 (PDA bump stored on-chain)
}

// ─── Program ────────────────────────────────────────────────────────────────

@program('counter_program')
class CounterProgram {

  /**
   * Initialize a new counter owned by the signer.
   * Creates the CounterAccount on-chain.
   */
  @instruction
  static initialize(
    @signer user: SystemAccount,
    @mutable @init({ payer: 'user', space: 'auto' }) counter: CounterAccount,
  ): void {
    counter.count = 0;
    counter.owner = user.key();
    counter.bump = 0;
  }

  /**
   * Increment the counter by 1.
   * Only the owner may increment.
   */
  @instruction
  static increment(
    @signer user: SystemAccount,
    @mutable @hasOne('owner') counter: CounterAccount,
  ): void {
    counter.count += 1;
  }

  /**
   * Decrement the counter by 1.
   * Only the owner may decrement.
   */
  @instruction
  static decrement(
    @signer user: SystemAccount,
    @mutable @hasOne('owner') counter: CounterAccount,
  ): void {
    counter.count -= 1;
  }

  /**
   * Reset the counter to zero.
   * Only the owner may reset.
   */
  @instruction
  static reset(
    @signer user: SystemAccount,
    @mutable @hasOne('owner') counter: CounterAccount,
  ): void {
    counter.count = 0;
  }
}
