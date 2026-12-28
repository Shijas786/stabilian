import { account, endpoint } from '../lib/http.mjs';
import { addr, balance, view, xlm } from '../scripts/stellar.mjs';
import faucet from '../faucet.json' with { type: 'json' };

export const GET = endpoint(async params => {
  const address = account(params.get('address'));
  // An account that was never funded, or has no USDC trustline, holds zero.
  const held = read => read.catch(error => {
    if (/Error\(Contract, #\d+\)/.test(error.message)) return 0n;
    throw error;
  });
  const [lumens, usdc, claimed, stock, tokens] = await Promise.all([
    held(view(xlm, 'balance', addr(address))), held(balance(address)),
    view(faucet.address, 'claimed', addr(address)),
    view(xlm, 'balance', addr(faucet.address)), balance(faucet.address),
  ]);
  return { address, lumens, usdc, claimed, stocked: stock >= 500000000n && tokens >= 50000000n };
});
