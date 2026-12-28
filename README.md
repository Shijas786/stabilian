# Stabilian

Fully collateralized XLM price protection for Blend borrowers on Stellar testnet.

A borrower with XLM collateral and USDC debt chooses a price barrier, premium, payout limit and expiry. A provider locks the entire payout in a separate Soroban vault and receives the premium. If the guarded XLM/USD price is at or below the barrier, the borrower can use that vault to repay Blend. The borrower cannot redirect the payout to a wallet.

## Testnet receipts · 28 December 2026

| Step | Receipt | Result |
| --- | --- | --- |
| Open position | [Blend submit](https://stellar.expert/explorer/testnet/tx/ddaa23e645ab010d43cdf679d99080f6ed99b355e2ae033701667fe30b21a160) | 1,000 XLM supplied as collateral; 60 USDC borrowed |
| Earlier deployment | [Previous payment](https://stellar.expert/explorer/testnet/tx/3cd2a120f601d0c140c1fde6c74790d5da601eb58021e1cc345ec4b67d08e856) | 20 USDC repaid before the current run, leaving 360717052 debt share units |
| Buy protection | [Create](https://stellar.expert/explorer/testnet/tx/a4a74eb19ee7b02c2ff93637aa873687d628f48b00320b76c5fda0877c706f38) · [Deposit](https://stellar.expert/explorer/testnet/tx/0778a36e2492fadaa3197d096a518f3639c9f025462b0f3fc2531efe8179f924) · [Fund](https://stellar.expert/explorer/testnet/tx/3c673b0df5770668d02635d725a446023736245cb1fbd12e8f265afbc682a472) | 1 USDC premium; 20 USDC locked |
| Repay | [Settle and repay](https://stellar.expert/explorer/testnet/tx/34c3c52b1a3ea441db1779627de27577d0409cf1ea9dca4dab930072f288a88c) | 20 USDC to Blend; debt shares fell from 360717052 to 180360184 base units |
| Second vault | [Create](https://stellar.expert/explorer/testnet/tx/e0f971d137cae2830a0d97d605d7410f3b0bf8293663156b8ac59375aaa8f914) · [Deposit](https://stellar.expert/explorer/testnet/tx/76364b4d46eb2410b9bcb4034f13128e5ada0e29a4f4786a2c0e6441a082174b) · [Fund](https://stellar.expert/explorer/testnet/tx/ab907c527a314e4cdd12132b653200d66c6b275ac68d8832f0bf70c8b5155e26) | Trigger below spot; settlement rejected |
| Refund | [Expire](https://stellar.expert/explorer/testnet/tx/8e8a9e003b3e5f3d5d2459cb428449a2a112e78912fed7eac3a79c32732b7410) | Provider balance rose from 944 to 964 USDC; both vaults closed empty |

The first barrier was intentionally **above** the live price ($0.1174305 vs. $0.1118386) to exercise settlement. This was not a market crash. Blend's testnet pool prices XLM separately from the price used for protection. The receipts prove repayment, not prevention of liquidation.

[Deployment IDs, uploads and Wasm hashes](deployment.json) · [Inputs, positions, transactions and final states](evidence.json). Prices, token amounts and debt shares in the JSON use seven decimal places; timestamps are Unix seconds. Debt shares are not a USDC balance.

## Check the receipts without a wallet

Use Node.js 22.12+ and npm. No keys or funded accounts are needed.

```sh
npm ci --ignore-scripts
npm run verify
```

This reads deployed Wasm, checks the recorded hashes and successful transaction ledgers, and queries each vault's final state and USDC balance. Historical balance deltas are assertions from the recorded run. Testnet resets and history retention can remove old data.

## Contracts and trust assumptions

- [Factory](contracts/factory/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/632f8fdd2cb46213a4f6fd3644b37bfb1b21077832c2d446b13270ebcc3daade). Borrowers authorize their terms. The factory fixes the pool, tokens and guard. Each vault has its own address and balance but shares a Protocol 28 executable reference. **The factory admin can replace the code of all vaults**, including funded ones. This testnet deployment is not audited.
- [Vault](contracts/policy/src/lib.rs) · [Wasm](https://stellar.expert/explorer/testnet/tx/e2fb75669c35ca4b8f54e8a092978fdaf7454c554565b156aae4e0c2b483a6bd). The borrower can recover an unmatched premium after the funding deadline. No partial funding. Policies last at most 24 days, plus up to a day of grace. After grace, anyone can return unclaimed collateral to its provider.
- [Guard](contracts/oracle-guard/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/944a2e31de988dddaa5b0dfbb50b083de049f2a386f00820610f971702667ebf). Both [Reflector](https://reflector.network/docs) (maximum age 10 minutes) and [Chainlink](https://docs.chain.link/data-feeds/stellar) (4 hours) must return positive, nonfuture prices. The median is valid only if the spread is at most 1.5% of the median. A [separate guard](https://stellar.expert/explorer/testnet/tx/891c5c7ed3aca6176ad889d84cd0980378ad86bad224cc42d753b095973a5bbe) with a one-second Reflector limit rejected a stale quote with error 5 at preflight. No failed transaction was broadcast.
- [Blend adapter](contracts/policy/src/blend.rs). The vault checks XLM collateral and USDC debt at deposit, funding and settlement. It caps repayment at remaining debt, checks that shares actually fell, and refunds unused collateral to the provider. A closed position cannot claim. Policies do not reserve debt exclusively; other repayments can reduce the amount covered.

If Blend has already opened a liquidation auction, the vault requests repayment and auction cancellation together. Blend must accept the resulting position's health and collateral or the whole transaction reverts. [Contract tests](contracts/policy/src/test.rs) cover both outcomes; the live position above had no active auction.

**Exercise is borrower-signed, not automatic.** Blend requires the position owner's authorization. The contract reads the latest quote at exercise, not a historical minimum. During grace, both source timestamps must still be at or before expiry. A missed crossing, feed outage, closed position or late signature can leave a borrower without a payout.

## Build and reproduce

The recorded build used Rust 1.100.0 and Stellar CLI 30.1.0. To compare the local binaries byte for byte:

```bash
rustup target add wasm32v1-none
cargo fmt --check
cargo test --locked
cargo clippy --locked --all-targets -- -D warnings
npm run build
npm run verify -- --local
```

To create your own receipts, use a fresh checkout. Supply `SHIELD_TESTNET_ROLES` through a secret manager as a JSON object with `admin`, `borrower` and `provider` keys, each a different disposable Stellar testnet secret seed. Never use mainnet keys. The following writes new local deployment and evidence files:

```bash
npm run accounts
npm run deploy
npm run e2e
npm run verify
```

The account step uses Friendbot and Blend's one-time faucet. The run requires a liquid Blend testnet pool and fresh, agreeing feeds. It submits real testnet transactions and waits for the second policy to expire. The remaining testnet debt stays open.

## License

MIT
