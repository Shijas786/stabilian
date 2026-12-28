import { account, endpoint } from '../lib/http.mjs';
import { addr, balance, view, xlm } from '../scripts/stellar.mjs';
import faucet from '../faucet.json' with { type: 'json' };

export const GET = endpoint(async params => {
  const address = account(params.get('address'));
  const [lumens, usdc, claimed, stock, tokens] = await Promise.all([
    view(xlm, 'balance', addr(address)), balance(address),
    view(faucet.address, 'claimed', addr(address)),
    view(xlm, 'balance', addr(faucet.address)), balance(faucet.address),
  ]);
  return { address, lumens, usdc, claimed, stocked: stock >= 500000000n && tokens >= 50000000n };
});
