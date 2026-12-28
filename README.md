# Stabilian

Fully collateralized XLM price protection for Blend borrowers on Stellar testnet.

A borrower with XLM collateral and USDC debt chooses a price barrier, premium, payout limit and expiry. A provider locks the entire payout in a separate Soroban vault and receives the premium. If the guarded XLM/USD price is at or below the barrier, the borrower can use that vault to repay Blend. The borrower cannot redirect the payout to a wallet.

## Testnet receipts · 28 December 2026

| Step | Receipt | Result |
| --- | --- | --- |
| Open position | [Blend submit](https://stellar.expert/explorer/testnet/tx/ddaa23e645ab010d43cdf679d99080f6ed99b355e2ae033701667fe30b21a160) | 1,000 XLM supplied as collateral; 60 USDC borrowed |
| Buy protection | [Create](https://stellar.expert/explorer/testnet/tx/70ab8dacf2cc49135274052b7c21dbf527b55fbf0e93cc5a225cd9f801451c71) · [Deposit](https://stellar.expert/explorer/testnet/tx/2a14ae8932f4ae63cd94940e440fbe59d23e8602dfc27d603ae189ec5b5c7e61) · [Fund](https://stellar.expert/explorer/testnet/tx/8c8aa15050dedf8214477162da3fb8e8c17f2b8dc0a0b9a070af17cb7a8bf7ee) | 1 USDC premium; 20 USDC locked |
| Repay | [Settle and repay](https://stellar.expert/explorer/testnet/tx/3cd2a120f601d0c140c1fde6c74790d5da601eb58021e1cc345ec4b67d08e856) | 20 USDC to Blend; debt shares fell from 541075520 to 360717052 base units |
| Second vault | [Create](https://stellar.expert/explorer/testnet/tx/aae55357b33309c7de42e2a80747979d8973b9caf7780b196d38200059b91bf0) · [Deposit](https://stellar.expert/explorer/testnet/tx/6b7eb3831015dcd8b8c3223e2dea92fcf0ad9343bd264ca9b998e2c862f2a73b) · [Fund](https://stellar.expert/explorer/testnet/tx/bed1470a3ea9d8f2d812821bfd83a20e8aef1534d34634454ff8d90a3b8ebb4f) | Trigger below spot; settlement rejected |
| Refund | [Expire](https://stellar.expert/explorer/testnet/tx/88f11e5512dbcbc10f06551efaa4589673475396cdc824a3e3ac0616d6929019) | Provider balance rose from 962 to 982 USDC; both vaults closed empty |

The first barrier was intentionally **above** the live price ($0.1173951 vs. $0.1118049) to exercise settlement. This was not a market crash. Blend's testnet pool prices XLM separately from the price used for protection. The receipts prove repayment, not prevention of liquidation.

[Deployment IDs, uploads and Wasm hashes](deployment.json) · [Inputs, positions, transactions and final states](evidence.json). Prices, token amounts and debt shares in the JSON use seven decimal places; timestamps are Unix seconds. Debt shares are not a USDC balance.

## Check the receipts without a wallet

Use Node.js 22.12+ and npm. No keys or funded accounts are needed.

```sh
npm ci --ignore-scripts
npm run verify
```

This reads deployed Wasm, checks the recorded hashes and successful transaction ledgers, and queries each vault's final state and USDC balance. Historical balance deltas are assertions from the recorded run. Testnet resets and history retention can remove old data.

## Contracts and trust assumptions

- [Factory](contracts/factory/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/11bc41301a1012ae3dbd235d4e8f9c196b134cc31cb5d444c936bcdc6cfec1c7). Borrowers authorize their terms. The factory fixes the pool, tokens and guard. Each vault has its own address and balance but shares a Protocol 28 executable reference. **The factory admin can replace the code of all vaults**, including funded ones. This testnet deployment is not audited.
- [Vault](contracts/policy/src/lib.rs) · [Wasm](https://stellar.expert/explorer/testnet/tx/7dd8ffb8e42c771e9ef204532f23ec50413654af2bdc96f494f621a5c518e59b). The borrower can recover an unmatched premium after the funding deadline. No partial funding. Policies last at most 24 days, plus up to a day of grace. After grace, anyone can return unclaimed collateral to its provider.
- [Guard](contracts/oracle-guard/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/6f07067d9663f6033e71804701842671540ace04b461c71538602df87304c261). Both [Reflector](https://reflector.network/docs) (maximum age 10 minutes) and [Chainlink](https://docs.chain.link/data-feeds/stellar) (4 hours) must return positive, nonfuture prices. The median is valid only if the spread is at most 1.5% of the median. A [separate guard](https://stellar.expert/explorer/testnet/tx/2fbce7dcec88819613ef06e1357ffe64477771f9900ea838fe6e26068eb2b285) with a one-second Reflector limit rejected a stale quote with error 5 at preflight. No failed transaction was broadcast.
- [Blend adapter](contracts/policy/src/blend.rs). The vault checks XLM collateral and USDC debt at deposit, funding and settlement. It caps repayment at remaining debt, checks that shares actually fell, and refunds unused collateral to the provider. A closed position cannot claim. Policies do not reserve debt exclusively; other repayments can reduce the amount covered.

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
