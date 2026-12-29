import { reviewedFunding, healthRules, riskRows, triggerLabel, testPriceNotice } from './offer.mjs';
import { StrKey } from '@stellar/stellar-sdk';
import { balanceAmount, number } from './portfolio.mjs';
import { passkeys } from './passkeys.mjs';
import { fundingLink } from '../public/funding-link.js';
import { marketById } from '../lib/markets.mjs';

const params = new URLSearchParams(location.search);
const index = params.get('fund');
const vault = params.get('vault');
const marketId = params.get('market');
const button = document.querySelector('#approve');
const notice = document.querySelector('#notice');
const inspect = document.querySelector('#inspect');
const explorer = 'https://stellar.expert/explorer/testnet';
const validVault = StrKey.isValidContract(vault ?? '');
const amount = n => `${BigInt(n) / 10000000n}.${String(BigInt(n) % 10000000n).padStart(7, '0')}`;
const date = n => new Date(Number(n) * 1000).toLocaleString();
let wallet, provider, reviewed;

async function getQuote() {
  inspect.hidden = !validVault;
  if (!validVault) throw new Error();
  fundingLink(index, vault, marketId);
  inspect.href = `${explorer}/contract/${vault}`;
  const query = new URLSearchParams({ index, vault });
  if (provider) query.set('provider', provider);
  const response = await fetch(`/api/funding?${query}`, { cache: 'no-store' });
  if (!response.ok) throw new Error();
  const quote = await response.json();
  if (quote.vault !== vault || quote.index !== index || quote.network !== 'testnet' ||
      quote.provider !== (provider ?? null) || (marketId && quote.marketId !== marketId)) throw new Error();
  return quote;
}

function review(quote) {
  const terms = quote.terms;
  const debtSymbol = quote.marketConfig?.debtSymbol ?? 'USDC';
  const oracleAsset = quote.marketConfig?.oracleAsset ?? 'XLM';
  const market = marketById(quote.marketId ?? marketId);
  const health = BigInt(terms.trigger_price) < 0n;
  const rows = [
    ['Policy', `#${index} · ${quote.status}`],
    ['Borrower', terms.borrower],
    [`Lock ${debtSymbol}`, amount(terms.max_payout)],
    [`Receive ${debtSymbol}`, amount(terms.premium)],
    ['Maximum loss · USDC', amount(quote.maximumLoss)],
    ['Trigger', triggerLabel(terms.trigger_price, oracleAsset)],
    health ? ['Blend health · test price', number(quote.market)] : [`Guard · ${oracleAsset}/USD`, quote.market ? amount(quote.market) : 'Unavailable'],
    ...riskRows(quote.plan, terms.premium, terms.max_payout),
    ['Fund by', date(terms.funding_deadline)],
    ['Expiry', date(terms.expires_at)],
    ['Unlock after', date(BigInt(terms.expires_at) + BigInt(terms.expiry_grace_period))],
  ];
  if (market?.proven === false)
    rows.push(['Market status', 'No repayment has been recorded on this market yet.']);
  if (provider) rows.push(['Provider', provider], ['Available USDC', balanceAmount(quote.available)]);
  const list = document.createElement('dl');
  for (const [label, value] of rows) {
    const dt = document.createElement('dt');
    const dd = document.createElement('dd');
    dt.textContent = label;
    dd.textContent = value;
    list.append(dt, dd);
  }
  document.querySelector('#offer').replaceChildren(list);
  const warning = document.querySelector('#price-warning');
  warning.textContent = health ? testPriceNotice : '';
  warning.hidden = !health || !quote.canFund;
  button.hidden = true;
  if (!quote.open) notice.textContent = 'This vault is not open for funding.';
  else if (quote.triggered === null) notice.textContent = 'Wait for a valid oracle price.';
  else if (quote.triggered) notice.textContent = 'The trigger is already met. Funding is paused here.';
  else if (provider && !quote.canFund) notice.textContent = 'Funding unavailable. Check your balance, the borrower’s position and that you are using separate accounts.';
  else {
    button.hidden = false;
    button.textContent = provider ? 'Sign funding' : 'Connect passkey';
    notice.textContent = `All locked USDC can go to Blend. ${health ? healthRules : 'Blend and guard prices may diverge.'}`;
    return quote;
  }
}

button.onclick = async () => {
  button.disabled = true;
  try {
    if (!provider) {
      wallet = passkeys();
      provider = await wallet.connect(true);
      if (!provider) throw new Error();
      reviewed = review(await getQuote());
    } else {
      const current = await getQuote();
      const args = reviewedFunding(reviewed, current);
      if (!args) {
        reviewed = review(current);
        if (reviewed) notice.textContent = 'Risk changed. Review the updated terms before signing.';
        return;
      }
      const receipt = await wallet.invoke(vault, ...args);
      button.hidden = true;
      notice.textContent = 'Vault funded.';
      inspect.href = `${explorer}/tx/${receipt.hash}`;
      inspect.textContent = 'View transaction ↗';
    }
  } catch {
    notice.textContent = 'Could not confirm. Check the vault before retrying.';
  } finally {
    button.disabled = false;
  }
};
getQuote().then(review).catch(() => {
  notice.textContent = 'Could not verify the funding request.';
});
