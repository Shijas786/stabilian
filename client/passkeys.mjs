import { Contract, Networks, contract, rpc, scValToNative } from '@stellar/stellar-sdk';
import { SmartAccountKit, IndexedDBStorage } from 'smart-account-kit';
import { bufferToBase64URLString, startAuthentication, startRegistration } from '@simplewebauthn/browser';
import { accountWasmHash, rpcUrl, webauthnVerifierAddress } from './config.mjs';
import { settlement, unsignedEntry } from './settlement.mjs';

const browser = { startRegistration, startAuthentication };

export function passkeys({ origin = location.origin, storage = new IndexedDBStorage(), webAuthn = browser } = {}) {
  const networkPassphrase = Networks.TESTNET;
  const kit = new SmartAccountKit({
    rpcUrl, networkPassphrase, accountWasmHash, webauthnVerifierAddress,
    rpName: 'Stabilian', rpId: new URL(origin).hostname, storage,
    webAuthn: {
      startAuthentication: options => webAuthn.startAuthentication(options),
      startRegistration(options) {
        // WebAuthn user handles are opaque, at most 64 bytes, independent of display names.
        const id = bufferToBase64URLString(crypto.getRandomValues(new Uint8Array(32)).buffer);
        const { optionsJSON } = options;
        return webAuthn.startRegistration({
          ...options, optionsJSON: { ...optionsJSON, user: { ...optionsJSON.user, id } },
        });
      },
    },
    relayerUrl: new URL('/api/relay', origin).href,
  });
  return {
    async create(label) {
      const result = await kit.createWallet('Stabilian', label, {
        autoSubmit: true, authenticatorSelection: { residentKey: 'required' },
      });
      if (!result.submitResult?.success) throw new Error(result.submitResult?.error ?? 'Deployment failed');
      return { address: result.contractId, hash: result.submitResult.hash };
    },
    async connect(prompt = false) {
      const wallet = await kit.connectWallet(prompt ? { fresh: true } : undefined);
      return wallet?.contractId ?? null;
    },
    disconnect: () => kit.disconnect(),
    async approveSettlement(vault, payout, expiration, auction = false, market) {
      if (!kit.contractId) throw new Error('Connect a passkey first');
      const root = settlement(vault, kit.contractId, payout, auction, market);
      const entry = unsignedEntry(kit.contractId, root, expiration);
      const signed = await kit.signAuthEntry(entry, { expiration, contextRuleIds: [0, 0] });
      return signed.toXdr('base64');
    },
    async invoke(contractId, method, ...args) {
      const tx = await contract.AssembledTransaction.buildWithOp(
        new Contract(contractId).call(method, ...args),
        { contractId, method, networkPassphrase, rpcUrl, publicKey: kit.deployerPublicKey,
          parseResultXdr: scValToNative },
      );
      const result = await kit.signAndSubmit(tx);
      if (!result.success) throw new Error(result.error);
      const receipt = await new rpc.Server(rpcUrl).pollTransaction(result.hash, { attempts: 40 });
      if (receipt.status !== 'SUCCESS') throw new Error(`${result.hash}: ${receipt.status}`);
      return { hash: result.hash, value: receipt.returnValue && scValToNative(receipt.returnValue) };
    },
  };
}
