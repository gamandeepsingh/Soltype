/**
 * Notes — the simplest possible Soltype program
 *
 * Create and delete on-chain text notes owned by a wallet.
 * 25 lines. No imports. Compiles to ~120 lines of Anchor Rust.
 */

@account
class Note {
  text: string
  author: Address
}

@program("notes")
class NotesProgram {

  @ix
  create(@sign user: Wallet, @create("user") note: Note, text: string) {
    note.text = text
    note.author = user.address
  }

  @ix
  delete(@sign user: Wallet, @auth("author") @reclaim("user") note: Note) {}
}
