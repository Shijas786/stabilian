import { Networks, Transaction } from '@stellar/stellar-sdk';
import { balance, broadcast, roles, server, unit } from './stellar.mjs';

for (const [role, key] of Object.entries(roles())) {
  const account = key.publicKey();
  try {
    await server.getAccount(account);
  } catch (error) {
    if (!/not found/i.test(error.message)) throw error;
    await server.requestAirdrop(account);
  }
  if (role === 'admin') continue;
  const hasTrustline = await balance(account).then(
    () => true,
    (error) => {
      if (!error.message.includes('Error(Contract, #13)')) throw error;
      return false;
    },
  );
  if (!hasTrustline) {
    const response = await fetch(
      `https://ewqw4hx7oa.execute-api.us-east-1.amazonaws.com/getAssets?userId=${account}`,
    );
    if (!response.ok) throw new Error(`Blend faucet ${response.status} for ${account}`);
    const tx = new Transaction(await response.text(), Networks.TESTNET);
    if (
      tx.source === account ||
      !tx.operations.every(
        (op) =>
          (op.type === 'changeTrust' && op.source === account) ||
          (op.type === 'payment' && op.source !== account && op.destination === account),
      )
    )
      throw new Error('Unexpected faucet transaction');
    tx.sign(key);
    console.log(role, (await broadcast(tx)).hash);
  }
  console.log(role, account, Number(await balance(account)) / Number(unit), 'USDC');
}
