import { StrKey } from '@stellar/stellar-sdk';
import deployment from '../deployment.json' with { type: 'json' };
import { u64, view } from '../scripts/stellar.mjs';
import { Invalid } from './http.mjs';
import { validateVault } from './sponsor.mjs';

export async function registeredVault(index, vault) {
  if (typeof index !== 'string' || !/^[1-9]\d{0,18}$/.test(index) ||
      !StrKey.isValidContract(vault)) throw new Invalid('Expected a policy index and vault');
  const address = await view(deployment.deployments.factory.address, 'policy_at', u64(index));
  if (address !== vault) throw new Invalid('Vault is not registered at this index');
  await validateVault(vault);
  return view(vault, 'get');
}
