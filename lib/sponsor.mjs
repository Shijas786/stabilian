import { Address, hash, scValToNative, xdr } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };
import faucet from '../faucet.json' with { type: 'json' };
import { accountWasmHash, webauthnVerifierAddress } from '../client/config.mjs';
import { Invalid } from './http.mjs';
import { market, server, view } from '../scripts/stellar.mjs';
import { markets, marketForVault } from './markets.mjs';

function check(condition) {
  if (!condition) throw new Invalid('Not a sponsored Stabilian call');
}

function checkWallet(create, signer) {
  const { executable, constructorArgs, contractIdPreimage } = create;
  check(executable.type === 'contractExecutableWasm' && executable.wasmHash.toXdr('hex') === accountWasmHash);
  check(constructorArgs.length === 2 && constructorArgs[0].type === 'scvVec' &&
    constructorArgs[1].type === 'scvMap' && constructorArgs[1].map?.length === 0);
  const signers = scValToNative(constructorArgs[0]);
  check(signers.length === 1 && signers[0].length === 3);
  const [kind, verifier, data] = signers[0];
  check(kind === 'External' && verifier === webauthnVerifierAddress && data instanceof Uint8Array &&
    data[0] === 4 && data.length > 65 && data.length <= 1088);
  check(contractIdPreimage.type === 'contractIdPreimageFromAddress' &&
    signer.startsWith('G') && Address.fromScAddress(contractIdPreimage.fromAddress.address).toString() === signer &&
    contractIdPreimage.fromAddress.salt.toXdr('hex') === Buffer.from(hash(data.slice(65))).toString('hex'));
}

function checkPosition(args, signer, market) {
  check(args.length === 4);
  const [from, spender, recipient, requests] = args.map(v => scValToNative(v));
  check(from === signer && from === spender && from === recipient && Array.isArray(requests) &&
    requests.length > 0 && requests.length <= 2);
  for (const { request_type, address, amount } of requests) {
    check(amount > 0n && ((request_type === 2 && address === market.collateral) ||
      ([4, 5].includes(request_type) && address === market.debt)));
  }
}

function decode(func, auth) {
  try {
    check(typeof func === 'string' && Array.isArray(auth) && auth.length <= 1);
    const host = xdr.HostFunction.fromXdr(func, 'base64');
    let signer;
    if (auth.length) {
      check(typeof auth[0] === 'string');
      const { credentials, rootInvocation } = xdr.SorobanAuthorizationEntry.fromXdr(auth[0], 'base64');
      const address = credentials.address ?? credentials.addressV2;
      check(address && address.signatureExpirationLedger > 0 && address.signature.type !== 'scvVoid');
      signer = Address.fromScAddress(address.address).toString();
      const root = rootInvocation.function;
      const signed = root.contractFn ?? root.createContractV2HostFn;
      const requested = host.invokeContract ?? host.createContractV2;
      check(signed && requested && signed.toXdr('hex') === requested.toXdr('hex'));
    }
    if (host.type === 'hostFunctionTypeCreateContractV2') {
      checkWallet(host.createContractV2, signer);
      return {};
    }
    check(host.type === 'hostFunctionTypeInvokeContract');
    const call = host.invokeContract;
    const method = call.functionName.toString();
    const target = Address.fromScAddress(call.contractAddress).toString();
    check(auth.length === (method === 'expire' ? 0 : 1));
    if (target === faucet.address) {
      check(method === 'claim' && call.args.length === 1 && scValToNative(call.args[0]) === signer);
      return { signer };
    }
    const factoryMarket = markets.find(item => item.factory === target);
    if (factoryMarket) {
      check(method === 'create_policy' && call.args.length === 2);
      const terms = scValToNative(call.args[1]);
      const expected = scValToNative(market(factoryMarket.guard, factoryMarket));
      check(terms.borrower === signer &&
        Object.keys(terms.market ?? {}).length === Object.keys(expected).length &&
        Object.entries(expected).every(([key, value]) => terms.market[key] === value));
      return { signer };
    }
    const poolMarket = markets.find(item => item.pool === target);
    if (poolMarket) {
      check(method === 'submit');
      checkPosition(call.args, signer, poolMarket);
      return { signer };
    }
    check(target.startsWith('C'));
    check(['deposit_premium', 'fund', 'fund_health', 'settle', 'expire', 'cancel_unfunded'].includes(method));
    check(call.args.length === (method === 'fund_health' ? 3 : method === 'fund' ? 1 : 0));
    if (method === 'fund' || method === 'fund_health') check(scValToNative(call.args[0]) === signer);
    if (method === 'fund_health') {
      const [, trigger, floor] = call.args.map(v => scValToNative(v));
      check(typeof trigger === 'bigint' && typeof floor === 'bigint' &&
        trigger > 10000000n && trigger <= 20000000n && floor > trigger);
    }
    return { signer, target };
  } catch {
    throw new Invalid('Not a sponsored Stabilian call');
  }
}

export async function validate({ func, auth }, rpc = server) {
  const { signer, target } = decode(func, auth);
  if (signer?.startsWith('C')) {
    const { executable } = await rpc.getContractInstance(signer);
    check(executable.type === 'contractExecutableWasm' && executable.wasmHash.toXdr('hex') === accountWasmHash);
  }
  if (!target) return;
  await validateVault(target, rpc);
}

export async function validateVault(target, rpc = server) {
  const { executable } = await rpc.getContractInstance(target);
  check(executable.type === 'contractExecutableExternalRef');
  const ref = executable.externalRef;
  const factory = Address.fromScAddress(ref.executableOwner).toString();
  const market = markets.find(item => item.factory === factory);
  check(ref.tag.toString() === 'policy-v1' && market);
  const digest = await rpc.getExternalRefWasmHash(ref);
  check(Buffer.from(digest).toString('hex') === deployment.uploads.policy.wasmHash);
  const policy = rpc.getVault ? await rpc.getVault(target) : await view(target, 'get');
  check(marketForVault(policy.terms, factory) === market);
  return { market, policy };
}

export async function relay({ func, auth }) {
  await validate({ func, auth });
  if (!process.env.CHANNELS_API_KEY) throw new Error('Missing sponsorship configuration');
  const response = await fetch('https://channels.openzeppelin.com/testnet/', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.CHANNELS_API_KEY}` },
    body: JSON.stringify({ params: { func, auth } }),
  });
  const result = await response.json();
  if (!response.ok || !result.success || !result.data?.hash) throw new Error('Submission failed');
  const { transactionId, hash, status } = result.data;
  return { success: true, data: { transactionId, hash, status } };
}
