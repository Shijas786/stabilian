import {
  Address, buildAuthorizationEntryPreimage, hash, Keypair, Networks, scValToNative, xdr,
} from '@stellar/stellar-sdk';
import { computeEntryAuthDigest } from 'smart-account-kit';
import { webauthnVerifierAddress } from '../client/config.mjs';
import { settlement } from '../client/settlement.mjs';
import { bytes, server, sym, u32, view } from '../scripts/stellar.mjs';
import { Invalid } from './http.mjs';
import { relay, validate, validateVault } from './sponsor.mjs';
import { registeredVault } from './vault.mjs';
import { watchWindow } from './underwriting.mjs';
import { marketForVault } from './markets.mjs';
import { healthReading } from './risk.mjs';

function requireValid(ok) {
  if (!ok) throw new Invalid('Invalid settlement approval');
}

export function call(vault, method, approval) {
  const args = new xdr.InvokeContractArgs({
    contractAddress: new Address(vault).toScAddress(), functionName: method, args: [],
  });
  return {
    func: xdr.HostFunction.hostFunctionTypeInvokeContract(args).toXdr('base64'),
    auth: approval ? [approval] : [],
  };
}

async function verifyPasskey(entry, borrower, { signature, signatureExpirationLedger }) {
  const ids = scValToNative(signature.map[0].val);
  const signers = signature.map[1].val.map;
  requireValid(ids.length === 2 && ids.every(id => id === 0) && signers.length === 1);
  const [kind, verifier, key] = scValToNative(signers[0].key);
  requireValid(kind === 'External' && verifier === webauthnVerifierAddress);
  const rule = await view(borrower, 'get_context_rule', u32(0));
  requireValid(rule.signers.length === 1 && rule.signers[0][1] === verifier &&
    Buffer.from(rule.signers[0][2]).equals(key));
  const { authDigest } = computeEntryAuthDigest(
    Networks.TESTNET, entry, signatureExpirationLedger, ids, 'preimage-v1',
  );
  requireValid(await view(verifier, 'verify', bytes(authDigest), bytes(key), signers[0].val));
}

export async function checkApproval(encoded, vault, terms, ledger, auction = false) {
  try {
    const entry = xdr.SorobanAuthorizationEntry.fromXdr(encoded, 'base64');
    const credentials = entry.credentials.addressV2;
    const { borrower, max_payout } = terms;
    const expiration = credentials.signatureExpirationLedger;
    requireValid(Address.fromScAddress(credentials.address).toString() === borrower &&
      expiration > ledger && expiration <= ledger + watchWindow + 120 &&
      entry.rootInvocation.toXdr('hex') === settlement(vault, borrower, max_payout, auction,
        marketForVault(terms)).toXdr('hex'));
    if (borrower.startsWith('G')) {
      const signer = Keypair.fromPublicKey(borrower);
      const payload = buildAuthorizationEntryPreimage(entry, expiration, Networks.TESTNET);
      const [sig] = scValToNative(credentials.signature);
      requireValid(credentials.signature.vec.length === 1 &&
        Buffer.from(sig.public_key).equals(signer.rawPublicKey()) &&
        signer.verify(hash(payload.toXdr()), sig.signature));
    } else {
      await verifyPasskey(entry, borrower, credentials);
    }
    return expiration;
  } catch {
    throw new Invalid('Invalid settlement approval');
  }
}

export function watchKey({ vault, auctionApproval }) {
  return auctionApproval ? `${vault}-auction` : vault;
}

export function continuation(message, meta, now = Date.now()) {
  const until = message.until ?? meta.expiresAt.getTime();
  const remaining = Math.floor((until - now) / 1000);
  if (meta.deliveryCount < 24 || remaining < 120) return null;
  return {
    message: { ...message, until },
    options: { idempotencyKey: `continue-${meta.messageId}`, delaySeconds: 30, retentionSeconds: remaining },
  };
}

export async function enrollment({ index, vault, approval, auctionApproval }) {
  const { status, terms } = await registeredVault(index, vault);
  await validate(call(vault, 'settle', approval));
  const ledger = await server.getLatestLedger();
  const remaining = Number(terms.expires_at + terms.expiry_grace_period) - Number(ledger.closeTime);
  if (status[0] !== 'Active' || remaining <= 0 || remaining > watchWindow) {
    throw new Invalid('Expected an active vault with at most six days remaining including grace');
  }
  const expiration = await checkApproval(approval, vault, terms, ledger.sequence);
  requireValid(expiration >= ledger.sequence + Math.ceil(remaining / 5));
  if (auctionApproval !== undefined) {
    requireValid(await checkApproval(auctionApproval, vault, terms, ledger.sequence, true) === expiration);
  }
  return { message: { index, vault, approval, auctionApproval, expiration }, remaining };
}

export function action({ status, terms }, ledger, quote, expiration) {
  if (status[0] !== 'Active') return 'closed';
  if (BigInt(ledger.closeTime) > terms.expires_at + terms.expiry_grace_period) return 'expire';
  if (ledger.sequence >= expiration || !quote || quote[1] > terms.expires_at) return 'wait';
  if (terms.trigger_price < 0n) {
    if (BigInt(ledger.closeTime) > terms.expires_at || quote[0] == null || quote[0] > -terms.trigger_price)
      return 'wait';
  } else if (quote[0] > terms.trigger_price) return 'wait';
  return 'settle';
}

export function waitingReason(terms, ledger, quote, expiration) {
  if (BigInt(ledger.closeTime) > terms.expires_at) return 'grace';
  if (ledger.sequence >= expiration) return 'lapsed';
  if (quote?.[0] == null || quote[1] > terms.expires_at) return 'ineligible';
  const trigger = terms.trigger_price < 0n ? -terms.trigger_price : terms.trigger_price;
  return quote[0] * 100n <= trigger * 105n ? 'near' : 'watching';
}

async function submission(hash, paid) {
  const tx = await server.pollTransaction(hash, { attempts: 6, sleepStrategy: () => 1000 }).catch(() => null);
  if (tx?.status === 'SUCCESS') return { code: paid ? 'paid' : 'refunded', closed: true, hash };
  if (tx?.status === 'FAILED') return { code: paid ? 'failed' : 'refundFailed', hash };
  return { code: paid ? 'submitted' : 'returning', hash };
}

export async function runKeeper({ vault, approval, auctionApproval, expiration }) {
  await validateVault(vault);
  const [policy, ledger] = await Promise.all([view(vault, 'get'), server.getLatestLedger()]);
  const { terms } = policy;
  const step = action(policy, ledger, null, expiration);
  if (step === 'closed') {
    const paid = policy.status[0] === 'Triggered';
    const topic = paid ? 'policy_triggered' : 'policy_expired';
    // Search from the earliest moment the vault could have closed, about five seconds a ledger.
    const earliest = paid ? policy.settled_at : terms.expires_at + terms.expiry_grace_period;
    const age = Math.max(0, Number(BigInt(ledger.closeTime) - earliest));
    const lookup = back => server.getEvents({
      startLedger: Math.max(1, ledger.sequence - back),
      filters: [{ type: 'contract', contractIds: [vault] }], limit: 100,
    }).then(({ events }) => events.find(e => e.topic[0].sym.toString() === topic)?.txHash);
    // The RPC keeps a limited history; fall back to the recent window when the start is too old.
    const hash = await lookup(Math.ceil(age / 4) + 120).catch(() => lookup(300)).catch(() => null);
    return { code: paid ? 'paid' : 'refunded', closed: true, hash };
  }
  if (step === 'expire') {
    const { data } = await relay(call(vault, 'expire'));
    return submission(data.hash, false);
  }
  if (ledger.sequence >= expiration) return { code: waitingReason(terms, ledger, null, expiration) };
  let quote;
  if (terms.trigger_price < 0n) {
    if (BigInt(ledger.closeTime) > terms.expires_at) return { code: 'grace' };
    const reading = await healthReading(vault);
    if (!reading.quote) return { code: reading.code };
    quote = reading.quote;
  } else {
    quote = await view(terms.market.oracle_guard, 'quote', sym(terms.market.oracle_asset));
  }
  if (action(policy, ledger, quote, expiration) !== 'settle') {
    return { code: waitingReason(terms, ledger, quote, expiration) };
  }
  // Only the exact request batch that Blend currently needs can succeed.
  try {
    const result = await relay(call(vault, 'settle', approval)).catch(error => {
      if (!auctionApproval) throw error;
      return relay(call(vault, 'settle', auctionApproval));
    });
    return submission(result.data.hash, true);
  } catch {
    return { code: 'failed' };
  }
}
