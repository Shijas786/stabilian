import { StrKey } from '@stellar/stellar-sdk';

export class Invalid extends Error {}

export function account(value) {
  if (!value || !(StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value))) {
    throw new Invalid('Expected a Stellar account or contract address');
  }
  return value;
}

export function endpoint(run, failure = 'Stellar testnet did not answer. Try again in a moment.') {
  return async request => {
    try {
      const value = await run(new URL(request.url).searchParams, request);
      return new Response(JSON.stringify(value, (_, v) => typeof v === 'bigint' ? v.toString() : v), {
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      });
    } catch (error) {
      const invalid = error instanceof Invalid;
      return Response.json({ success: false, error: invalid ? error.message : failure },
        { status: invalid ? 400 : 502 });
    }
  };
}
