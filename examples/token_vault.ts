/**
 * Token Vault Program — Advanced DSL Example
 *
 * Demonstrates:
 *   - PDA-derived vault account with seeds
 *   - Multi-account instructions
 *   - Close account pattern
 *   - Amount parameter (non-account instruction input)
 *   - Ownership guards
 */

import { program, account, instruction } from 'ts-anchor';
import { signer, mutable, init, pda, hasOne, close } from 'ts-anchor/constraints';
import { PublicKey } from 'ts-anchor/types';

// ─── Accounts ───────────────────────────────────────────────────────────────

@account
class VaultState {
  authority: PublicKey;    // → Pubkey
  totalDeposited: number;  // → u64
  totalWithdrawn: number;  // → u64
  depositCount: number;    // → u64
  bump: number;            // → u64
}

// ─── Program ────────────────────────────────────────────────────────────────

@program({ name: 'token_vault', programId: '22222222222222222222222222222222' })
class TokenVaultProgram {

  /**
   * Initialize a vault PDA for the given authority.
   * Seeds: ["vault", authority.key()]
   */
  @instruction
  static initialize(
    @signer authority: SystemAccount,
    @mutable @init({ payer: 'authority', space: 'auto' })
    @pda(['vault', authority.key()])
    vault: VaultState,
  ): void {
    vault.authority = authority.key();
    vault.totalDeposited = 0;
    vault.totalWithdrawn = 0;
    vault.depositCount = 0;
    vault.bump = 0;
  }

  /**
   * Record a deposit into the vault.
   * Only the vault authority may call this.
   */
  @instruction
  static deposit(
    @signer authority: SystemAccount,
    @mutable @hasOne('authority') vault: VaultState,
    amount: number,
  ): void {
    vault.totalDeposited += amount;
    vault.depositCount += 1;
  }

  /**
   * Record a withdrawal from the vault.
   * Only the vault authority may call this.
   */
  @instruction
  static withdraw(
    @signer authority: SystemAccount,
    @mutable @hasOne('authority') vault: VaultState,
    amount: number,
  ): void {
    vault.totalWithdrawn += amount;
  }

  /**
   * Close the vault account and reclaim rent to the authority.
   */
  @instruction
  static closeVault(
    @signer authority: SystemAccount,
    @mutable @hasOne('authority') @close('authority') vault: VaultState,
  ): void {
    vault.totalDeposited = 0;
    vault.totalWithdrawn = 0;
  }
}
