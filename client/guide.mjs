import { collateralMarket, healthIssue, marketMismatch, phase } from './portfolio.mjs';

export const steps = ['Passkey', 'Assets', 'Loan', 'Policy', 'Premium', 'Funding', 'Offline'];

export function nextStep({ signer, funds, position, rows, partial }, reports) {
  const collateral = position.collateralSymbol;
  const debt = position.debtSymbol;
  const debtBalance = BigInt(position.debtBalance ?? position.usdcDebt ?? 0);
  const collateralBalance = BigInt(funds?.collateral ?? funds?.lumens ?? 0);
  const canClaim = funds?.canClaim ?? true;
  if (!signer) return [0, 'Connect or create a passkey to manage your own loan.', 'Connect passkey', 'account'];
  if (!funds) return [1, 'Could not read your balances.', 'Refresh balances', 'refresh'];
  if (marketMismatch(position)) {
    const target = collateralMarket(position);
    return [2, `This position is not backed by ${collateral} in this market.`,
      target ? `Switch to ${target.name}` : 'Open loan', target ? 'switchMarket' : 'loan', target];
  }
  if (!debtBalance) {
    if (!funds.claimed && !collateralBalance) {
      if (!canClaim) {
        const label = `Get testnet ${collateral} from Blend's faucet ↗`;
        return [1, label, label, 'blendFaucet'];
      }
      return funds.stocked ? [1, `Receive 50 ${collateral} and 5 Blend ${debt} on testnet.`, 'Claim assets', 'grant'] :
        [1, 'The faucet is empty. Check again before borrowing.', 'Check faucet', 'refresh'];
    }
    return [2, `Review your ${collateral} collateral and ${debt} debt before signing.`, 'Open Blend loan', 'loan'];
  }
  const mine = rows.filter(r => r.state.terms.borrower === signer);
  const find = status => mine.find(r => phase(r, +position.timestamp) === status);
  const active = find('Active');
  if (active) {
    const issue = healthIssue(active, position);
    if (issue) return [6, `Policy #${active.index} · ${issue}`, 'Review policy', 'inspect', active];
    const data = reports?.get(active)?.data;
    const report = data?.report;
    if (report?.closed) return [7, 'The worker saw this policy close. Refresh your loan.', 'Refresh loan', 'refresh'];
    if (report && ['watching', 'near', 'submitted'].includes(report.code) && data.now - report.attempt <= 120)
      return [7, `Worker checking policy #${active.index}. Review alerts and remaining risk.`, 'Worker & alerts', 'monitor'];
    if (report || data === null)
      return [6, `Review worker status for policy #${active.index}. Check Blend manually now.`, 'Worker & alerts', 'monitor'];
    return [6, `Policy #${active.index} is funded. Approve a single repayment while offline.`, 'Review approval', 'inspect', active];
  }
  const grace = mine.find(r => phase(r, +position.timestamp) === 'In grace' && +r.state.terms.trigger_price > 0);
  if (grace) return [6, `Policy #${grace.index} is in grace. Check whether a price from before expiry still allows repayment.`, 'Review repayment', 'inspect', grace];
  const open = find('Open');
  if (open) return [5, `Share policy #${open.index} with a separate provider. Refresh after they fund it.`, 'Share funding link', 'inspect', open];
  const newPolicy = find('Deposit due');
  if (newPolicy) return [4, `Deposit the premium for policy #${newPolicy.index} before funding closes.`, 'Review premium', 'inspect', newPolicy];
  return [3, partial ? 'Only loaded policies are shown. Check earlier vaults before creating another.' :
    'Set the payout limit, premium and trigger for your loan.', 'Request protection', 'requestPolicy'];
}
