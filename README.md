# Stabilian

Fully collateralized XLM price protection for Blend borrowers on Stellar testnet.

A borrower with XLM collateral and USDC debt chooses a Blend health threshold or a guarded XLM/USD price, premium, payout limit and expiry. A provider locks the entire payout in a separate Soroban vault and receives the premium. When the agreed trigger is reached the borrower can use that vault to repay Blend, never to withdraw to a wallet.

## Two loans, one price drop

Open **Compare receipts** on the [dashboard](https://stabilian.vercel.app/position.html#proof). Both testnet loans started with 100 XLM collateral and 30 USDC borrowed. An [oracle change](https://stellar.expert/explorer/testnet/tx/d54d37a3035dc66cdefbcc3e91a7d4c238115705ce6ddb7bf7d4819c42f31519) from $0.42 to $0.34 took both below 1.0 health.

| Loan | Action | Debt · USDC | Health | XLM retained |
| --- | --- | --- | --- | --- |
| [Protected auction](https://stellar.expert/explorer/testnet/tx/11f346abc48b2479ff1ce6b63ef22eb16f28ca18fd9abc60ae996f87a79bd83f) | [10 USDC payout and auction closure](https://stellar.expert/explorer/testnet/tx/6e4ab4969cf8599f1e307a1332bf403ef62d4ddc90950c9b78d89cd51236c103) | 30 → 20 | 0.969 → 1.4535 | 100 |
| [Control auction](https://stellar.expert/explorer/testnet/tx/ca47f5d05e60f5bdd5e957bd478eb5210132e74450a093397ab152f564ef6e39) | [Partial liquidation](https://stellar.expert/explorer/testnet/tx/a10a5520980107eb4311309b5aaf5908b5209a5f5b13cad2704750183ade409d) | 30 → 9 | 0.969 → 3.198 | 99.0063603 |

Rounded results from [the run](crash-evidence.json). A liquidator took on debt and received collateral early in the auction. This is not an economic loss comparison. The control borrower also supplied pool liquidity and funded the protected vault; neither balance counted as collateral. The [script](scripts/crash.mjs) deployed the shared pool's exact Wasm in isolation with a [controlled oracle and backstop metadata](scripts/crash-fixture/src/lib.rs). The borrower signed settlement directly. No live market crash, competing bots or guarantee of rescue. Run `npm run verify -- --crash` to check receipts, or `node scripts/crash.mjs` after building with funded roles to repeat the test (resumes from `target/crash-run.json`).

**Choosing a trigger.** Positive `trigger_price` means guarded USD. Negative means the negated Blend health threshold (seven decimals, above 1 and at most 2). Health policies require `fund_health(provider, trigger, minimum)` with an explicit threshold and a signed minimum starting health above it. The vault snapshots shares and checks the pool oracle, rates and risk factors live through expiry, not during grace. More debt shares, fewer collateral shares or other collateral/liability assets block a payout. An unsafe post-repayment position reverts. `receipt()` stores both sides of the health repayment.

**Sizing and pricing.** Funding review estimates the USDC shortfall for 1.5 health using the current shares and a proportional XLM drop to the trigger, rounded up to a basis point. Feeds can diverge. The suggested premium is a rule of thumb, not actuarial pricing: 10% of the limit for a drop under 5%, 5% for a drop under 15%, otherwise 2%, plus 0.25 percentage points per additional started day.

## Try both sides

1. Open the [borrower dashboard](https://stabilian.vercel.app/position.html). The published position is read-only. Create a passkey and claim 50 testnet XLM and 5 Blend USDC from the [limited faucet](faucet.json), once per address while supplies last.
2. Open a Blend loan, request protection, then open the new vault to deposit the premium. Share its funding link. A request alone does not protect the loan.
3. With a different passkey on the [provider dashboard](https://stabilian.vercel.app/position.html#provider), claim assets and select **Open requests**. Review the payout, loss and deadline before funding.
4. Check the balance inside the vault. The borrower can sign a qualifying repayment manually or approve the exact payout for offline execution. Without monitoring, return unused collateral manually after grace. If nobody funds the request, reclaim the premium after the funding deadline.

Dashboard client transactions using a software authenticator: [claim](https://stellar.expert/explorer/testnet/tx/45a774888384a088bd62b77c0e1796a3a0f26334b1c48673dabdb2685ea89010) · [borrow](https://stellar.expert/explorer/testnet/tx/57826658333b30dc1d275d41055d6508f4671517f1df8815b4358af94550003d) · [create](https://stellar.expert/explorer/testnet/tx/ea7811c10fc2e5314566e521f24a9713278e16215653a4f65d29e760f9d1aec1) · [deposit](https://stellar.expert/explorer/testnet/tx/340dcc93ffddeaecc9ca7bc13edfc7a559d734b09357692eac9dcae39adca57a).

## Testnet receipts · 28 December 2026

| Step | Receipt | Result |
| --- | --- | --- |
| Unsafe funding refused | [Create](https://stellar.expert/explorer/testnet/tx/fa07145061879f8381039a73679eaa6ec4eaa487acebcb671f10d8054a4155d8) · [Deposit](https://stellar.expert/explorer/testnet/tx/9048fc1619c1051b9df488715cf4c455d4ea540df524262421f6d7b40d6a0c3d) · [Reclaim premium](https://stellar.expert/explorer/testnet/tx/c4dda6409102d8ff91742a6947325524f9f99fddfdb16736787d0678e25bde5c) | Trigger set 5% above the feed: `fund` fails with `BarrierReached`, so no provider can lock USDC into it |
| Buy protection | [Create](https://stellar.expert/explorer/testnet/tx/67a6fb9a1c8c93e84ad8b9f1df778da370fd179c1bf8783f3607958a6e250101) · [Deposit](https://stellar.expert/explorer/testnet/tx/99fa1b7af8b9150ed21eb65840a604ff70bc1cec673f8f4c568b43fd165f4835) · [Fund](https://stellar.expert/explorer/testnet/tx/351ee8b2cbf53743e53f579a8686e43a5a189692b14abfafd7870881da78818c) | 20 USDC locked for a 1 USDC premium |
| Repay | [Settle and repay](https://stellar.expert/explorer/testnet/tx/9ae6021a6ab49eb9945784b7237d5b3245eb52e3fa6b95598207835dbb97f68e) | 20 USDC to Blend; debt shares fell from 531932901 to 351623880 base units |
| Second vault | [Create](https://stellar.expert/explorer/testnet/tx/43c30b670095b7fca330421e0acf5e677bd15e33013ce7411fbe241de0c4669b) · [Deposit](https://stellar.expert/explorer/testnet/tx/fdbc71e593224af640a08faf638a0911b149362c08c82fb8d56af824da9598b8) · [Fund](https://stellar.expert/explorer/testnet/tx/d1083d5ddd35d0fe4855940c8902d3fa4b033edc4ac60fccba36bd43668b444f) | Trigger at half the feed price |
| Refund | [Expiry](https://stellar.expert/explorer/testnet/tx/4736a435fc44877bcefb1c3d3eee3fed61606c8ab179f4430e8706386301e33d) | Provider balance rose from 224.5 to 244.5 USDC; both vaults closed empty |

The trigger sat one tick under the live feed ($0.1101099). The vault settled after the feed moved to $0.1100676: a small real price move, not a market crash. Blend's testnet pool prices XLM separately from the price used for protection. The receipts prove repayment, not prevention of liquidation.

[Deployment IDs, uploads and Wasm hashes](deployment.json) · [Inputs, positions, transactions and final states](evidence.json). Prices, token amounts and debt shares in the JSON use seven decimal places; timestamps are Unix seconds. Debt shares are not a USDC balance.

## Live services

- The [homepage](https://stabilian.vercel.app) animates automatically. If your device requests reduced motion, use **Play motion** or [open with full animation](https://stabilian.vercel.app/?motion=full). Only those devices show the play and pause controls. Your device settings stay unchanged.
- [View position](https://stabilian.vercel.app/position.html) reads Blend without connecting a wallet. To size protection, [stress the position](https://stabilian.vercel.app/api/position?address=GBNVIBHIL4ZTRDO43C426PMM45U2ARZCGHYHZPNVSMGD3M4LON5YDEFS&dropBps=9000&targetBps=15000&payout=10000000): a 90% fall in Blend's XLM price, a 1.5 target health factor and 1 USDC of repayment. `plan` estimates the minimum repayment **or** XLM top-up, not both. The [client](client/position.mjs) requires a separate signature for either action.
- Each policy's `fundingUrl` opens its terms, oracle price and maximum net loss. The [Web NFC helper](public/funding-link.js) writes only that URL. The page rechecks the factory index, vault code, terms and passkey account balance before requesting `fund`. It declines already-triggered or unavailable quotes, and the vault itself rejects `fund` once the guarded price is at or under the trigger (`BarrierReached`), so a price move before inclusion cannot hand the borrower an immediate payout.
- [Borrower risk](https://stabilian.vercel.app/api/position?address=GBNVIBHIL4ZTRDO43C426PMM45U2ARZCGHYHZPNVSMGD3M4LON5YDEFS): pass a `G…` or `C…` address. `healthFactor` is risk-adjusted collateral divided by risk-adjusted liabilities, scaled by `10^decimals`, or `null` without debt. `xlmThreshold` is the lowest safe Blend price tick with other prices and rates fixed; it is `null` without relevant exposure or with XLM liabilities. Reads span the reported ledger range, not an atomic snapshot. `market` is the separate protection quote, or `null` when unavailable.
- [Policy feed](https://stabilian.vercel.app/api/policies): up to five newest vaults. Pass `?before=<next>` for the next page, or `?account=<address>` for every vault where that account is borrower or provider among the 300 newest. `payment_refs()` returns Protocol 30 muxed contract addresses for premium (ID 1) and collateral (ID 2). Both credit the same vault. Use `deposit_premium` and `fund`, **not direct transfers**, to update policy state.
- [Passkey client](client/passkeys.mjs): on HTTPS, `passkeys()` uses WebAuthn and IndexedDB. Call `create(label)`, `connect()` to restore a local session, `connect(true)` to prompt, `invoke(contractId, method, ...scVals)` to sign, or `disconnect()`. A new account still needs collateral. `POST /api/relay` accepts `{func, auth}` as base64 XDR and uses a server-only `CHANNELS_API_KEY` for OpenZeppelin Channels. Sponsorship covers the configured account deployment, self-directed Blend collateral/borrow/repay calls, policy creation and permitted vault actions. It does not cover token transfers.

The [smart-account run](passkey-evidence.json) used a **software WebAuthn signer**, not a physical authenticator. It [deployed an account](https://stellar.expert/explorer/testnet/tx/7a1a3c9d57bbbb022909f0641052098e27a8d5003a00d13ee34e9633d38dbb44), [supplied 50 XLM and borrowed 5 USDC](https://stellar.expert/explorer/testnet/tx/4577d30129dc58be2849c4c0d5cdd086196c91e3e8e7d8fccc8e2be7c26013a3), then waited for the live feed to cross the trigger and [settled with sponsored fees](https://stellar.expert/explorer/testnet/tx/31ac5b2bb2ae81a7618b394f41559a110f4d80d3aca1511c71c2d127f6a5d222). Debt fell from 45078357 to 179 share units, not zero.

**Funding boundary:** [Circle's Stellar CCTP](https://developers.circle.com/cctp/references/stellar) mints [Circle USDC](https://developers.circle.com/stablecoins/usdc-contract-addresses), not this pool's [Blend testnet asset](https://stellar.expert/explorer/testnet/asset/USDC-GATALTGTWIOT6BUDBCZM3Q4OQ4BO2COLOAZ7IYSKPLC2PMSOPPGF5V56). A provider would need a separate conversion before signing `fund`. Direct cross-chain deposits are not supported.

## Check the receipts without a wallet

Use Node.js 22.12+ and npm. No keys or funded accounts are needed.

```sh
npm ci --ignore-scripts
npm test
npm run verify
npm run verify -- --passkey
npm run verify -- --offline
npm run registry
```

This reads deployed Wasm, checks the recorded hashes and successful transaction ledgers, decodes payment references and queries each vault's final state and USDC balance. Historical balance deltas are assertions from the recorded run. The optional passkey check requires recent RPC history. Testnet resets and history retention can remove old data.

Registry records: [guard](https://stellar-registry-testnet.fly.dev/v1/wasms/unverified/stabilian-guard), [factory](https://stellar-registry-testnet.fly.dev/v1/wasms/unverified/stabilian-factory), [policy](https://stellar-registry-testnet.fly.dev/v1/wasms/unverified/stabilian-policy). Publication under `unverified` and byte-for-byte checks are **not** independent build verification. The [release workflow](.github/workflows/release.yml) requests Stellar Expert build attestations when the deployment manifest changes on `main`. `npm run registry -- --require-verified` fails unless the Registry reports verification for all three.

## Contracts and trust assumptions

- [Factory](contracts/factory/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/c868370671c971de84ea74be3f900cf1d4c8666823206c42cafdf8627d3b7679). Borrowers authorize their terms. The factory fixes the pool, tokens and guard. Each vault has its own address and balance but shares a Protocol 28 executable reference. The factory admin can only *propose* new vault code. `propose_policy_code` starts a 30-day delay, longer than the 25 days any vault can live, so code never changes under a vault that existed when the change was announced. `pending_policy_code` shows the proposal, the admin can withdraw it, and anyone can apply it with `publish_policy_code` once the delay has passed. The admin is still a single key. This testnet deployment is not audited.
- [Vault](contracts/policy/src/lib.rs) · [Wasm](https://stellar.expert/explorer/testnet/tx/adbd51ba5ea81ef3b71e54851d39bc2b2a88fce8c7d8cf84780ffc5ea5fb344e). The borrower can recover an unmatched premium after the funding deadline. No partial funding. The contract permits up to 24 days plus a day of grace; the dashboard limits the total to six days and gives providers the first half of the term, at most 24 hours, to fund. After grace, anyone can return unclaimed collateral to its provider.
- [Guard](contracts/oracle-guard/src/lib.rs) · [deployment](https://stellar.expert/explorer/testnet/tx/190c5a1be17504d2a0aeda0e88d80f31a8499bb82d187fe891b7654a79136cd5). Both [Reflector](https://reflector.network/docs) (maximum age 10 minutes) and [Chainlink](https://docs.chain.link/data-feeds/stellar) (4 hours) must return positive, nonfuture prices. The median is valid only if the spread is at most 1.5% of the median. A [separate guard](https://stellar.expert/explorer/testnet/tx/bec39748f807ad67b6c3bdbd7bbea1c921ddce34ba31051edef5c73d37b7f88f) with a one-second Reflector limit rejected a stale quote with error 5 at preflight. No failed transaction was broadcast.
- [Blend adapter](contracts/policy/src/blend.rs). The vault checks XLM collateral and USDC debt at deposit, funding and settlement. It caps repayment at remaining debt, checks that shares actually fell, and refunds unused collateral to the provider. A closed position cannot claim. Policies do not reserve debt exclusively; other repayments can reduce the amount covered.

If Blend has already opened a liquidation auction, the vault requests repayment and auction cancellation together. Blend must accept the resulting position's health and collateral or the whole transaction reverts. [Contract tests](contracts/policy/src/test.rs) cover both outcomes; the live position above had no active auction.

## Offline protection

A provider [agreed to a 1.1 health trigger](https://stellar.expert/explorer/testnet/tx/bbc3cf347902a2737350c80fd0645b16c2e69442af7b91b844dc0f9a4e8796a5) on the shared Blend testnet pool. The loan stayed above the threshold and the worker [returned the full payout](https://stellar.expert/explorer/testnet/tx/cfaa3a61c409c3a1810b110de81d01a0d5d2beeec769bb85952c48e205655853). In a separate [six-day policy](extended-passkey-evidence.json) a software passkey disconnected before funding; the worker [repaid 5 USDC](https://stellar.expert/explorer/testnet/tx/4f66e003d025a1b5218efb5315a6db04df3b8bcf40bd49a8cb9ccaf36205ede7) when the live feed crossed the trigger. This checks long-window enrollment and execution on a real price move, not six continuous days of uptime.

Verify with `npm run verify -- --health --extended`. To repeat, run `npm run e2e:offline -- --health` and `npm run e2e:passkey -- --offline --extended` sequentially. The health run assumes the borrower starts and stays above 1.1.

The [offline run](offline-evidence.json) signed before funding, with the trigger one tick under the live feed. When the market crossed it, the worker [repaid 1 USDC](https://stellar.expert/explorer/testnet/tx/20806db844033b972d2e9d5192c59bdb26b29771890a9592fdeea164c91da249). It [refunded a second vault](https://stellar.expert/explorer/testnet/tx/c9bb25a69c59a12b6a17ad5c7f1ce7eac327ba7982d36de11917cba1cc035ecb) after grace. The [software passkey run](offline-passkey-evidence.json) added 1 XLM, signed and disconnected before funding. [Settlement](https://stellar.expert/explorer/testnet/tx/73b4e31ca45fd8d244d0d9963a4982820b4855b2f07a94f2c7671c2da8ad58de) left 105 base units of debt shares.

Run `npm run e2e:offline` and `npm run e2e:passkey -- --offline` against a matching hosted deployment with the testnet roles below. These write new evidence files and submit testnet transactions. The first needs an existing borrower with USDC debt. The scripts record the signing ledger locally and compare the actual transaction authorization byte for byte. The chain confirms the authorization used, not when it was signed.

Blend requires the position owner's signature. The borrower can sign at exercise or approve one exact `settle → Blend.submit` invocation ahead of time. The [hosted worker](lib/keeper.mjs) receives the signed authorization, never a wallet key. It cannot change the vault, amount or recipient. A liquidation auction needs a second approval for the batch that also clears the auction.

Call `approveSettlement(vault, payout, expirationLedger)` on the connected passkey client. Once funded, `POST /api/watch` with `{index, vault, approval, auctionApproval?}` using a decimal string index. The watcher accepts active policies with at most six days left including grace. A Vercel Queue targets 30-second checks, retries errors after a minute and attempts a permissionless refund after grace. After 24 deliveries the worker schedules a continuation with the original retention deadline (ten minutes after grace). Delays and platform backoff can still occur.

### Worker status and alerts

The [borrower dashboard](https://stabilian.vercel.app/position.html) guides a first loan from passkey creation through funding and offline approval. **Worker & alerts** shows the last successful check and up to 20 status changes per policy. If there is no check for two minutes, check Blend manually. An accepted approval is not a successful check or a repayment receipt.

Choose **Get private Telegram alerts** on a funded policy, then tap Start in the bot's private chat. Anyone can follow a public vault, up to 100 chats per policy. Alerts only run when the borrower enables offline repayment. They cover readings within 5% above the trigger, failed checks and repayments, confirmed payouts and refunds. Use `/stop <vault>` in that chat to unsubscribe. Delivery is best effort: abrupt crossings can skip the early warning, and a stopped worker cannot send alerts.

For hosting, connect a private Vercel Blob store (`BLOB_READ_WRITE_TOKEN`). The public `GET /api/monitor?vault=…` returns worker observations, never chat IDs or signed approvals. Each record expires 14 days after its last write; the worker removes chat IDs on closure. Telegram is optional: set server-only `TELEGRAM_BOT_TOKEN` and `TELEGRAM_USERNAME` for a dedicated bot. With the same variables, run `node scripts/telegram.mjs` after deploying to `stabilian.vercel.app` to register the authenticated webhook. Repeat on token rotation.

This is best effort. The vault reads the latest quote, not a historical minimum. During grace, both source timestamps must be at or before expiry. A missed crossing, outage, expired ledger approval or reduction of debt below the approved amount can require manual exercise or prevent a payout.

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

For sponsored runs, deploy the API with the matching manifest and set `SHIELD_RELAY_URL` to its `/api/relay` URL for expiry. For `npm run e2e:passkey`, set `SHIELD_ORIGIN` to that API's HTTPS origin and inject `STABILIAN_PASSKEY_TEST` (base64 PKCS#8 DER disposable P-256 key) alongside the roles. This creates a new testnet account, uses 50 XLM from the borrower and 5 USDC from the provider, and overwrites the passkey receipts. Use only disposable test funds; the software signer does not persist a browser session.

## License

MIT
