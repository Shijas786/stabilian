import { Contract, rpc } from '@stellar/stellar-sdk';
import { reviewedFunding, healthNotice, healthRules, riskRows, triggerLabel, testPriceNotice } from './offer.mjs';
import { watchWindow } from '../lib/underwriting.mjs';
import { rpcUrl } from './config.mjs';
import { $, api, button, close, details, el, explorer, link, run, show } from './dialog.mjs';
import { balanceAmount, date, healthIssue, number, phase, price, short, visiblePolicies } from './portfolio.mjs';
import { fundingLink, writeFundingTag } from '../public/funding-link.js';
import { reportDialog } from './monitor.mjs';

async function quote(row, signer) {
  const query = new URLSearchParams({ index: row.index, vault: row.address });
  if (row.market?.id) query.set('market', row.market.id);
  if (signer) query.set('provider', signer);
  const result = await api(`funding?${query}`);
  if (result.network !== 'testnet' || result.index !== row.index || result.vault !== row.address ||
      result.marketId !== row.market?.id ||
      result.provider !== (signer ?? null) || result.status !== row.state.status[0] ||
      JSON.stringify(result.terms) !== JSON.stringify(row.state.terms)) {
    throw Error('The vault changed. Close and refresh before continuing.');
  }
  return result;
}

function share(row) {
  const url = fundingLink(row.index, row.address, row.market?.id);
  const copy = button('Copy funding link', () => run('Copying…', async () => {
    await navigator.clipboard.writeText(url);
    $('notice').textContent = 'Funding link copied.';
  }));
  const nodes = [copy, link('Open funding link', url)];
  if (globalThis.NDEFReader) nodes.push(button('Write NFC tag', () => run('Hold the tag nearby…', async () => {
    await writeFundingTag(row.index, row.address, row.market?.id);
    $('notice').textContent = 'Funding link written.';
  })));
  return nodes;
}

async function expire(vault) {
  const func = new Contract(vault).call('expire').body.invokeHostFunctionOp.hostFunction.toXdr('base64');
  const { data: { hash } } = await api('relay', { func, auth: [] });
  const tx = await new rpc.Server(rpcUrl).pollTransaction(hash, { attempts: 40 });
  if (tx.status !== 'SUCCESS') throw Error('Could not confirm expiry. Check the vault before retrying.');
  return { hash };
}

function offline(row, context, auction) {
  const { wallet, signer } = context;
  const { index, address: vault, state: { terms } } = row;
  const payout = BigInt(terms.max_payout);
  show('Approve offline repayment', details([
    ['Vault', vault], ['Borrower', signer], [`To Blend · ${row.market?.debtSymbol ?? 'USDC'}`, number(payout)],
    ['Trigger', triggerLabel(terms.trigger_price, row.market?.oracleAsset)], ['Expires', date(terms.expires_at)],
    ['Auction approval', auction ? 'Separate signature' : 'No'],
  ]), ...(BigInt(terms.trigger_price) < 0n ? [el('p', testPriceNotice, 'market-warning')] : []),
  el('p', 'One settlement, only for this vault and amount. No permission to borrow or withdraw. The worker can submit while you are offline. Monitoring is best effort; a change in debt can invalidate repayment.'),
  el('p', auction ? 'A second approval allows closing a liquidation auction only in the same repayment.' :
    'This approval cannot close an active liquidation auction.'),
  button(auction ? 'Sign both approvals' : 'Sign approval', () => run('Confirm the repayment with your passkey…', async () => {
    const current = await quote(row, signer);
    const remaining = +terms.expires_at + +terms.expiry_grace_period - +current.timestamp;
    if (remaining <= 0 || remaining > watchWindow) throw Error('Monitoring requires at most six days left including grace.');
    const expiration = current.ledger + remaining + 120;
    const approval = await wallet.approveSettlement(vault, payout, expiration, false, row.market);
    const auctionApproval = auction ? await wallet.approveSettlement(vault, payout, expiration, true, row.market) : undefined;
    const receipt = await api('watch', { index, vault, approval, auctionApproval });
    if (receipt.vault !== vault) throw Error('Watch not confirmed.');
    try { localStorage.setItem(`stabilian.watch.${vault}`, String(receipt.expiration)); } catch {}
    show('Monitoring requested', el('p', `Approval submitted for policy #${index}. Valid through ledger ${receipt.expiration}, subject to the vault deadline. This is not a repayment receipt.`), button('Done', close));
    context.refresh();
  }), 'primary'));
}

export function inspect(row, context) {
  const { address: vault, index, state: { terms, provider, repaid } } = row;
  const { signer, review } = context;
  const owner = signer === terms.borrower;
  const unlock = +terms.expires_at + +terms.expiry_grace_period;
  const title = `Policy #${index}`;
  show(title);
  run('Checking vault and current eligibility…', async () => {
    const q = await quote(row, signer);
    const status = phase(row, +q.timestamp);
    const health = BigInt(terms.trigger_price) < 0n;
    const issue = status === 'Active' && healthIssue({ ...row, riskStatus: q.riskStatus }, null, !owner);
    const values = [
      ['Status', issue || status], ['Borrower', terms.borrower], ['Provider', provider ?? 'Unmatched'],
      [`Payout limit · ${row.market?.debtSymbol ?? 'USDC'}`, number(terms.max_payout)],
      [`Premium · ${row.market?.debtSymbol ?? 'USDC'}`, number(terms.premium)],
      [`Max loss · ${row.market?.debtSymbol ?? 'USDC'}`, number(q.maximumLoss)],
      ['Trigger', triggerLabel(terms.trigger_price, row.market?.oracleAsset)],
      health ? ['Blend health · test price', number(q.market)] : ['Guard price', price(q.market)],
      ['Latest feed update', q.quoteTime ? date(q.quoteTime) : 'Unavailable'],
      ['Fund by', date(terms.funding_deadline)],
      ['Expiry', date(terms.expires_at)], ['Unlock after', date(unlock)],
      [`Repaid · ${row.market?.debtSymbol ?? 'USDC'}`, number(repaid)],
    ];
    const active = q.status === 'Active';
    const proof = el('div', '', 'reserve');
    proof.append(el('strong', `Vault balance · ${number(q.locked)} ${row.market?.debtSymbol ?? 'USDC'}`));
    proof.append(el('small', active ? (BigInt(q.locked) >= BigInt(terms.max_payout) ?
      'Balance covers the full payout limit.' : 'Warning: balance is below the payout limit.') :
      'Only a funded, active policy can pay out.'));
    const progress = el('ol', '', 'progress');
    for (const [name, when] of [['Created', row.state.created_at], ['Funded', row.state.funded_at],
      [q.status === 'Expired' ? 'Refunded' : q.status, row.state.settled_at]]) {
      if (when) progress.append(el('li', `${name} · ${date(when)}`));
    }
    const actions = [];
    if (['Active', 'Expired', 'Triggered'].includes(q.status))
      actions.push(button('Worker & alerts', () => run('Reading worker…',
        () => reportDialog(row, context.provider || signer === provider))));
    if (health) actions.push(el('p', healthRules));
    if (q.receipt) {
      values.push([`Debt · ${row.market?.debtSymbol ?? 'USDC'}`, q.receipt.map(r => number(r.debt)).join(' → ')],
        ['Health', q.receipt.map(r => r.health == null ? 'Debt free' : number(r.health)).join(' → ')]);
    }
    if (!signer && ['Open', 'Active', 'Refundable', 'Deposit due', 'Unlockable', 'In grace'].includes(status)) {
      actions.push(button('Connect passkey', context.account, 'primary'));
    }
    if (status === 'Open') {
      values.push(...riskRows(q.plan, terms.premium, terms.max_payout));
      if (signer && !owner) {
        values.push([`Available ${row.market?.debtSymbol ?? 'USDC'}`, balanceAmount(q.available)], ['Balance committed', q.utilizationBps == null ? '—' : `${+q.utilizationBps / 100}%`]);
        if (q.canFund) actions.push(button('Review funding', () => review('Fund this vault', [['Vault', vault], ...values],
          `${row.market?.proven === false ? 'No repayment has been recorded on this market yet. ' : ''}You can lose the full deposit minus premium. ${health ? healthNotice : 'Blend and guard prices may diverge.'}`,
          async wallet => {
            const args = reviewedFunding(q, await quote(row, signer));
            if (!args) throw Error('Risk changed. Refresh and review again.');
            return wallet.invoke(vault, ...args);
          }), 'primary'));
        else actions.push(el('p', q.triggered ? 'Trigger already met. Funding paused.' : 'Funding unavailable. Check balance, borrower eligibility and price availability.'));
      }
      actions.push(...share(row));
    }
    const action = (label, method, message) => button(label, () => review(label, [['Vault', vault], ...values],
      message, async wallet => {
        await quote(row, signer);
        return method === 'expire' ? expire(vault) : wallet.invoke(vault, method);
      }), 'primary');
    if (owner && status === 'Deposit due') actions.push(action('Deposit premium', 'deposit_premium',
      'Deposit the premium into this vault. You may reclaim it after the funding deadline if nobody funds the policy.'));
    if (owner && status === 'Refundable') actions.push(action('Reclaim premium', 'cancel_unfunded',
      'The funding period ended. Return this premium to your account.'));
    if (owner && ['Active', 'In grace'].includes(status)) {
      if (q.triggered && +q.quoteTime <= +terms.expires_at && (!health || status === 'Active'))
        actions.push(action('Repay from vault', 'settle', 'Send up to the payout limit directly to Blend.'));
      else actions.push(el('p', 'Manual repayment requires an eligible reading at or below the trigger.'));
      let submitted;
      try { submitted = localStorage.getItem(`stabilian.watch.${vault}`); } catch {}
      if (submitted) actions.push(el('p', `Offline approval submitted on this device through ledger ${submitted}.`));
      if (status === 'Active' && !issue && unlock - +q.timestamp <= watchWindow) {
        actions.push(button('Enable offline repayment', () => offline(row, context, false)),
          button('Include auction closure', () => offline(row, context, true)));
      }
    }
    if (signer && status === 'Unlockable') actions.push(action('Return collateral', 'expire',
      'Grace has ended. Anyone may return the remaining collateral to the registered provider. No signature is needed.'));
    show(title, link(`View vault ${short(vault)} ↗`, `${explorer}/contract/${vault}`), proof, progress, details(values), ...actions);
  });
}

export function renderVaults(context) {
  const { rows, provider, address, partial } = context;
  const filter = $('filter').value;
  const time = +context.position.timestamp;
  const selected = visiblePolicies(rows, filter, address, provider, time);
  if (filter === 'open') selected.sort((a, b) => {
    const rate = row => Number(BigInt(row.state.terms.premium) * 10000n / BigInt(row.state.terms.max_payout));
    return rate(b) - rate(a);
  });
  $('summary').textContent = `${selected.length} ${selected.length === 1 ? 'policy' : 'policies'} · ${partial ? 'Totals only include loaded vaults. Load earlier vaults or refresh.' : 'Select a vault for terms and available actions.'}`;
  $('list').replaceChildren(...selected.map(row => {
    const item = el('div', '', 'record');
    const { terms } = row.state;
    const status = phase(row, time);
    const issue = status === 'Active' && healthIssue(row, null, address !== terms.borrower);
    const cells = [[`#${row.index} · ${short(row.address)}`, issue || status],
      [`Limit · ${row.market?.debtSymbol ?? 'USDC'}`, number(terms.max_payout)],
      [`Premium · ${row.market?.debtSymbol ?? 'USDC'}`, number(terms.premium)],
      ['Trigger', triggerLabel(terms.trigger_price, row.market?.oracleAsset)]];
    if (status === 'Open') cells.splice(3, 0, ['Return on payout',
      `${(Number(BigInt(terms.premium) * 10000n / BigInt(terms.max_payout)) / 100).toFixed(2)}%`]);
    for (const [name, value] of cells) {
      const cell = el('div');
      const label = el('b', value);
      if (!item.childElementCount) {
        label.className = 'phase';
        label.dataset.status = issue ? 'Paused' : status;
      }
      cell.append(el('small', name), label);
      item.append(cell);
    }
    item.append(button('Details', () => inspect(row, context)));
    return item;
  }));
}
