/**
 * Token Vault — Soltype example with PDA + close
 */

@account
class Vault {
  authority: Address
  totalDeposited: number
  totalWithdrawn: number
  bump: number
}

@program({ name: "token_vault", programId: "22222222222222222222222222222222" })
class TokenVaultProgram {

  @ix
  initialize(
    @sign authority: Wallet,
    @create("authority") @seeds(["vault"]) vault: Vault,
  ) {
    vault.authority = authority.address
    vault.totalDeposited = 0
    vault.totalWithdrawn = 0
    vault.bump = 0
  }

  @ix
  deposit(
    @sign authority: Wallet,
    @mut @auth("authority") vault: Vault,
    amount: number,
  ) {
    vault.totalDeposited += amount
  }

  @ix
  withdraw(
    @sign authority: Wallet,
    @mut @auth("authority") vault: Vault,
    amount: number,
  ) {
    vault.totalWithdrawn += amount
  }

  @ix
  closeVault(
    @sign authority: Wallet,
    @mut @auth("authority") @reclaim("authority") vault: Vault,
  ) {}
}
