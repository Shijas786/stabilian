import { randomBytes } from 'node:crypto';
import {
  Account,
  Address,
  Contract,
  Networks,
  Operation,
  SorobanDataBuilder,
  TransactionBuilder,
  rpc,
  xdr,
} from '@stellar/stellar-sdk';
import { setTimeout as delay } from 'node:timers/promises';
import evidence from '../evidence.json' with { type: 'json' };
import { defaultMarket } from '../lib/markets.mjs';
import {
  addr,
  bytes,
  i128,
  invoke,
  market,
  roles,
  server,
  struct,
  sym,
  u64,
  view,
  write,
} from './stellar.mjs';

const POLICY_ERRORS = {
  1: 'AlreadyInitialized',
  2: 'InvalidAmount',
  3: 'InvalidTimeline',
  4: 'InvalidTrigger',
  5: 'InvalidStatus',
  6: 'FundingClosed',
  7: 'PolicyExpired',
  8: 'BarrierNotReached',
  9: 'TooEarly',
  10: 'InvalidPosition',
  11: 'InvalidRepayment',
  12: 'SelfFunding',
  13: 'InvalidQuote',
  14: 'ExposureChanged',
  15: 'BarrierReached',
};

const selectedMarket = defaultMarket; // testnet-xlm
const { admin, borrower, provider } = roles();
const owner = borrower.publicKey();
const seller = provider.publicKey();
const stranger = admin.publicKey();
const guard = selectedMarket.guard;
const factory = selectedMarket.factory;
const now = () => Math.floor(Date.now() / 1000);

const premium = 500_000n; // 0.05 USDC
const payout = 10_000_000n; // 1.00 USDC

function buildTerms({ trigger, fundingDeadline, expiresAt, grace = 60, maxPayout = payout, prem = premium }) {
  return struct({
    borrower: addr(owner),
    market: market(guard, selectedMarket),
    trigger_price: i128(trigger),
    premium: i128(prem),
    max_payout: i128(maxPayout),
    funding_deadline: u64(fundingDeadline),
    expires_at: u64(expiresAt),
    expiry_grace_period: u64(grace),
  });
}

async function simFootprint(signerAddress, contractId, method, ...args) {
  const source = new Account(signerAddress, '0');
  const tx = new TransactionBuilder(source, { fee: '10000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(90)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new Error(`Footprint helper ${method} failed: ${sim.error}`);
  }
  return {
    readOnly: sim.transactionData.getReadOnly(),
    readWrite: sim.transactionData.getReadWrite(),
  };
}

function mergeFootprints(footprints) {
  const rwMap = new Map();
  const roMap = new Map();
  for (const fp of footprints) {
    for (const key of fp.readWrite) {
      rwMap.set(key.toXDR('base64'), key);
    }
    for (const key of fp.readOnly) {
      roMap.set(key.toXDR('base64'), key);
    }
  }
  for (const k of rwMap.keys()) {
    roMap.delete(k);
  }
  return {
    readOnly: [...roMap.values()],
    readWrite: [...rwMap.values()],
  };
}

function parseError(rawError) {
  const contractMatch = rawError.match(/Error\(Contract, #(\d+)\)/);
  if (contractMatch) {
    const code = Number(contractMatch[1]);
    const name = POLICY_ERRORS[code] || `ContractError#${code}`;
    return {
      error: `Error(Contract, #${code}) — PolicyError::${name}`,
      errorCode: `Error(Contract, #${code})`,
      errorName: `PolicyError::${name}`,
    };
  }
  const authMatch = rawError.match(/Error\(Auth, ([A-Za-z0-9_]+)\)/);
  if (authMatch) {
    return {
      error: `Error(Auth, ${authMatch[1]})`,
      errorCode: `Error(Auth, ${authMatch[1]})`,
      errorName: `Auth::${authMatch[1]}`,
    };
  }
  return { error: rawError, errorCode: rawError, errorName: null };
}

function extractOnChainError(done) {
  const events = done.diagnosticEventsXdr || [];
  for (const e of events) {
    try {
      const ts = e.event?.body?.v0?.topics || [];
      if (ts.length >= 2 && ts[0]?.type === 'scvSymbol' && ts[0].sym.toString() === 'error') {
        const s = ts[1]?.error;
        if (!s) continue;
        if (s.type === 'sceContract') {
          return `Error(Contract, #${s.contractCode})`;
        }
        if (s.type === 'sceAuth') {
          return `Error(Auth, ${(s.code?.name || 'InvalidAction').replace(/^scec/, '')})`;
        }
        if (s.type === 'sceContext') {
          return `Error(Context, ${(s.code?.name || 'InvalidAction').replace(/^scec/, '')})`;
        }
        return `Error(${s.type})`;
      }
    } catch {
      // ignore unparseable diagnostic event
    }
  }
  return null;
}

function buildSourceAuthOp(contract, method, args) {
  const invokeArgs = new xdr.InvokeContractArgs({
    contractAddress: new Address(contract).toScAddress(),
    functionName: method,
    args,
  });
  const authEntry = new xdr.SorobanAuthorizationEntry({
    credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(),
    rootInvocation: new xdr.SorobanAuthorizedInvocation({
      function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(invokeArgs),
      subInvocations: [],
    }),
  });
  return Operation.invokeHostFunction({
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(invokeArgs),
    auth: [authEntry],
  });
}

async function runAttack({
  id,
  name,
  gain,
  explanation,
  signer,
  callerRole,
  contract,
  method,
  args,
  footprints,
  expectedError,
  expectAuthFailure = false,
  includeSourceAuth = false,
}) {
  console.log(`\n[Attack ${id}] ${name}`);
  const op = includeSourceAuth
    ? buildSourceAuthOp(contract, method, args)
    : new Contract(contract).call(method, ...args);
  const account = await server.getAccount(signer.publicKey());

  // 1. Preflight check: verify the contract refuses it (unless testing auth, which simulation records rather than rejects).
  const simTx = new TransactionBuilder(account, { fee: '10000', networkPassphrase: Networks.TESTNET })
    .addOperation(new Contract(contract).call(method, ...args))
    .setTimeout(90)
    .build();
  const sim = await server.simulateTransaction(simTx);
  if (!expectAuthFailure && !rpc.Api.isSimulationError(sim)) {
    throw new Error(`REAL BUG: Attack "${name}" succeeded in simulation!`);
  }
  console.log(`  preflight: ${rpc.Api.isSimulationError(sim) ? sim.error : 'requires borrower auth (submitting without it)'}`);

  // 2. Build a real Soroban transaction with explicit footprint + resources and broadcast it on-chain.
  const merged = mergeFootprints(footprints);
  const sorobanData = new SorobanDataBuilder()
    .setReadOnly(merged.readOnly)
    .setReadWrite(merged.readWrite)
    .setResources(5_000_000, 40_000, 10_000)
    .setResourceFee(500_000)
    .build();

  const freshAccount = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(freshAccount, { fee: '600000', networkPassphrase: Networks.TESTNET })
    .addOperation(op)
    .setSorobanData(sorobanData)
    .setTimeout(90)
    .build();
  tx.sign(signer);

  const sent = await server.sendTransaction(tx);
  if (!['PENDING', 'DUPLICATE'].includes(sent.status)) {
    throw new Error(`sendTransaction rejected (${sent.status}): ${sent.errorResult?.toXDR('base64')}`);
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 40 });
  if (done.status === 'SUCCESS') {
    throw new Error(`REAL BUG: Attack "${name}" SUCCEEDED on-chain! tx=${sent.hash}`);
  }
  if (done.status !== 'FAILED') {
    throw new Error(`Unexpected tx status for "${name}": ${done.status} (${sent.hash})`);
  }

  const onChainErr = extractOnChainError(done);
  if (!onChainErr) {
    throw new Error(`Could not extract on-chain error for "${name}" (${sent.hash})`);
  }
  if (expectedError && onChainErr !== expectedError) {
    throw new Error(`Wrong on-chain error for "${name}" (${sent.hash}): got "${onChainErr}", expected "${expectedError}"`);
  }
  const parsed = parseError(onChainErr);
  console.log(`  on-chain FAILED: ${sent.hash} (ledger ${done.ledger}) -> ${parsed.error}`);

  return {
    id,
    name,
    gain,
    contract,
    method,
    caller: callerRole,
    txHash: sent.hash,
    ledger: done.ledger,
    status: done.status,
    error: parsed.error,
    errorCode: parsed.errorCode,
    errorName: parsed.errorName,
    explanation,
    explorerUrl: `https://stellar.expert/explorer/testnet/tx/${sent.hash}`,
  };
}

// --- Setup tiny fixture vaults on testnet-xlm ---
console.log('Querying live XLM price from oracle guard...');
const [livePrice] = await view(guard, 'quote', sym(selectedMarket.oracleAsset));
console.log(`Live XLM price: ${livePrice}`);

// Fixture 1: Active vault with trigger_price = 1 (well below live price)
console.log('\nCreating Fixture 1 (Active vault, trigger below live price)...');
const t1 = now();
const activePolicy = (
  await invoke(
    borrower,
    factory,
    'create_policy',
    bytes(randomBytes(32)),
    buildTerms({ trigger: 1n, fundingDeadline: t1 + 120, expiresAt: t1 + 900, grace: 60 }),
  )
).value;
await invoke(borrower, activePolicy, 'deposit_premium');
await invoke(provider, activePolicy, 'fund', addr(seller));
console.log(`Fixture 1 Active vault: ${activePolicy}`);

// Fixture 2: AwaitingFunding vault whose trigger is ALREADY HIT (trigger = livePrice * 2)
console.log('\nCreating Fixture 2 (AwaitingFunding vault, trigger already hit)...');
const t2 = now();
const alreadyHitPolicy = (
  await invoke(
    borrower,
    factory,
    'create_policy',
    bytes(randomBytes(32)),
    buildTerms({ trigger: livePrice * 2n, fundingDeadline: t2 + 120, expiresAt: t2 + 900, grace: 60 }),
  )
).value;
await invoke(borrower, alreadyHitPolicy, 'deposit_premium');
console.log(`Fixture 2 already-hit vault: ${alreadyHitPolicy}`);

// Fixture 3: AwaitingFunding vault with short funding_deadline (for stranger cancel_unfunded)
console.log('\nCreating Fixture 3 (AwaitingFunding vault, short funding deadline)...');
const t3 = now();
const shortDeadline = t3 + 25;
const unfundedPolicy = (
  await invoke(
    borrower,
    factory,
    'create_policy',
    bytes(randomBytes(32)),
    buildTerms({ trigger: 1n, fundingDeadline: shortDeadline, expiresAt: t3 + 900, grace: 60 }),
  )
).value;
await invoke(borrower, unfundedPolicy, 'deposit_premium');
console.log(`Fixture 3 unfunded vault: ${unfundedPolicy} (deadline ${shortDeadline})`);

// Collect helper footprints
const activeFp = await simFootprint(owner, activePolicy, 'get');
const guardFp = await simFootprint(owner, guard, 'quote', sym(selectedMarket.oracleAsset));
const alreadyHitFp = await simFootprint(seller, alreadyHitPolicy, 'get');
const settledPolicy = evidence.triggered.policy;
const settledFp = await simFootprint(owner, settledPolicy, 'get');
const validTermsForFp = buildTerms({
  trigger: 1n,
  fundingDeadline: now() + 120,
  expiresAt: now() + 900,
  grace: 60,
});
const zeroPayoutSalt = bytes(randomBytes(32));
const factoryCreateFp = await simFootprint(
  owner,
  factory,
  'create_policy',
  zeroPayoutSalt,
  validTermsForFp,
);

const attacks = [];

// Attack 1: Repay a loan before the trigger is reached
attacks.push(
  await runAttack({
    id: 'early-repay',
    name: 'Repay a loan before the trigger is reached',
    gain: 'Force the provider to pay off the borrower\'s Blend debt while XLM is still well above the trigger price.',
    explanation: 'The vault queries the live oracle guard and refuses settlement because the XLM price is still above the trigger.',
    signer: borrower,
    callerRole: 'borrower',
    contract: activePolicy,
    method: 'settle',
    args: [],
    footprints: [activeFp, guardFp],
    includeSourceAuth: true,
    expectedError: 'Error(Contract, #8)',
  }),
);

// Attack 2: Fund a policy whose trigger is already hit
attacks.push(
  await runAttack({
    id: 'fund-already-triggered',
    name: 'Fund a policy whose trigger is already hit',
    gain: 'Lock a provider\'s USDC into a vault that the borrower could immediately settle for an instant payout.',
    explanation: 'The fund guard checks the oracle before accepting collateral and rejects any vault whose trigger is already crossed.',
    signer: provider,
    callerRole: 'provider',
    contract: alreadyHitPolicy,
    method: 'fund',
    args: [addr(seller)],
    footprints: [alreadyHitFp, guardFp],
    expectedError: 'Error(Contract, #15)',
  }),
);

// Attack 3: Repay without the borrower's approval
attacks.push(
  await runAttack({
    id: 'unauthorized-repay',
    name: 'Repay without the borrower\'s approval',
    gain: 'Trigger settlement on someone else\'s loan without the borrower signing the transaction.',
    explanation: 'Soroban auth enforces borrower.require_auth() on settle() and rejects any caller who is not the borrower.',
    signer: provider,
    callerRole: 'provider (not borrower)',
    contract: activePolicy,
    method: 'settle',
    args: [],
    footprints: [activeFp, guardFp],
    expectAuthFailure: true,
    expectedError: 'Error(Auth, InvalidAction)',
  }),
);

// Attack 4: Settle an already-settled vault
attacks.push(
  await runAttack({
    id: 'double-settle',
    name: 'Settle an already-settled vault',
    gain: 'Drain a vault a second time after it has already repaid the borrower\'s loan.',
    explanation: 'Once a vault moves to Triggered status, settle() rejects all further calls with InvalidStatus.',
    signer: borrower,
    callerRole: 'borrower',
    contract: settledPolicy,
    method: 'settle',
    args: [],
    footprints: [settledFp],
    expectedError: 'Error(Contract, #5)',
  }),
);

// Attack 5: Refund or expire a vault before its expiry
attacks.push(
  await runAttack({
    id: 'early-expire',
    name: 'Refund a vault before its expiry',
    gain: 'Pull the provider\'s collateral out early while the borrower is still paying for protection.',
    explanation: 'expire() checks ledger timestamp against expires_at + grace period and refuses early withdrawal with TooEarly.',
    signer: provider,
    callerRole: 'provider',
    contract: activePolicy,
    method: 'expire',
    args: [],
    footprints: [activeFp],
    expectedError: 'Error(Contract, #9)',
  }),
);

// Attack 6: Cancel a policy after it is funded
attacks.push(
  await runAttack({
    id: 'cancel-funded',
    name: 'Cancel a policy after it is funded',
    gain: 'Reclaim the borrower\'s premium after the provider has already locked collateral and earned it.',
    explanation: 'cancel_unfunded() only runs in AwaitingFunding status and rejects Active vaults with InvalidStatus.',
    signer: borrower,
    callerRole: 'borrower',
    contract: activePolicy,
    method: 'cancel_unfunded',
    args: [],
    footprints: [activeFp],
    expectedError: 'Error(Contract, #5)',
  }),
);

// Attack 7: Create a policy with nonsense terms (zero payout)
attacks.push(
  await runAttack({
    id: 'zero-payout-terms',
    name: 'Create a policy with zero payout',
    gain: 'Deploy a malformed vault with zero coverage that violates payout > premium invariants.',
    explanation: 'The policy constructor validates max_payout > premium > 0 and rejects zero-payout terms with InvalidAmount.',
    signer: borrower,
    callerRole: 'borrower',
    contract: factory,
    method: 'create_policy',
    args: [
      zeroPayoutSalt,
      buildTerms({
        trigger: 1n,
        fundingDeadline: now() + 120,
        expiresAt: now() + 900,
        grace: 60,
        maxPayout: 0n,
      }),
    ],
    footprints: [factoryCreateFp],
    includeSourceAuth: true,
    expectedError: 'Error(Contract, #2)',
  }),
);

// Wait for Fixture 3's funding_deadline to pass so Attack 8 hits borrower.require_auth()
const waitSecs = shortDeadline - now() + 8;
if (waitSecs > 0) {
  console.log(`\nWaiting ${waitSecs}s for Fixture 3 funding deadline to pass...`);
  await delay(waitSecs * 1000);
}
const unfundedFp = await simFootprint(stranger, unfundedPolicy, 'get');

// Attack 8: A stranger tries to reclaim the premium
attacks.push(
  await runAttack({
    id: 'stranger-reclaim',
    name: 'Stranger tries to reclaim the borrower\'s premium',
    gain: 'Steal the escrowed USDC premium from an unfunded vault after its funding window closes.',
    explanation: 'cancel_unfunded() enforces borrower.require_auth() and rejects any third-party account.',
    signer: admin,
    callerRole: 'stranger (neither borrower nor provider)',
    contract: unfundedPolicy,
    method: 'cancel_unfunded',
    args: [],
    footprints: [unfundedFp],
    expectAuthFailure: true,
    expectedError: 'Error(Auth, InvalidAction)',
  }),
);

const output = {
  network: 'testnet',
  marketId: selectedMarket.id,
  factory,
  guard,
  recordedAt: new Date().toISOString(),
  fixtures: {
    activePolicy,
    alreadyHitPolicy,
    unfundedPolicy,
    settledPolicy,
  },
  attacks,
};

write('attacks.json', output);
write('public/attacks.json', output);
console.log(`\nRecorded ${attacks.length} real failed testnet transactions to attacks.json and public/attacks.json.`);
