/**
 * Counter — minimal Soltype example
 *
 * This is the entire program. No imports, no boilerplate.
 * Soltype compiles this to a production-ready Anchor/Rust program.
 */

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

  @ix
  decrement(@sign user: Wallet, @mut @auth("owner") counter: Counter) {
    counter.count -= 1
  }

  @ix
  reset(@sign user: Wallet, @mut @auth("owner") counter: Counter) {
    counter.count = 0
  }
}
