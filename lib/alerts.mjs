export const reasons = {
  watching: 'Above the trigger. No repayment needed.',
  near: 'Within 5% above the trigger. Check your Blend position.',
  ineligible: 'No eligible reading. Check your debt and collateral manually.',
  exposureChanged: 'Paused: restore your collateral or debt to the funded level.',
  invalidPosition: 'Paused: check that the loan has only the agreed collateral and debt assets.',
  invalidQuote: 'Paused: Blend’s price is stale or invalid. Check the loan manually.',
  unavailable: 'Worker check failed. Check Blend manually while the worker retries.',
  lapsed: 'Approval expired. Renew it or manage your loan manually.',
  failed: 'Repayment submission failed. Check Blend now and repay manually if needed.',
  refundFailed: 'Refund failed. Check the vault and return the collateral manually.',
  submitted: 'Repayment submitted. Waiting for confirmation from the vault.',
  grace: 'Coverage ended. Waiting for the refund deadline.',
  returning: 'Refund submitted. Waiting for confirmation from the vault.',
  paid: 'The vault repaid Blend. Check your remaining debt.',
  refunded: 'The vault returned the unused payout to the provider.',
};

export function providerMessage(code, message) {
  if (code === 'exposureChanged') return 'Paused: the borrower needs to restore collateral or debt to the funded level.';
  if (code === 'paid') return "The vault repaid the borrower's Blend debt.";
  if (code === 'refunded') return 'Your unused payout was returned to you.';
  return message?.replace(/\byour debt\b/gi, "the borrower's Blend debt")
    .replace(/\byour loan\b/gi, "the borrower's loan");
}

export function observe(previous, result, at) {
  if (previous?.closed || previous?.attempt > at) return previous;
  const { code, hash, closed = false } = result;
  const changed = previous?.code !== code;
  const events = previous?.events ?? [];
  return {
    code, closed, attempt: at,
    checked: code === 'unavailable' ? previous?.checked ?? null : at,
    events: changed ? [{ code, at, hash }, ...events].slice(0, 20) : events,
  };
}

export function signal(report, time) {
  if (!report) return 'No worker check recorded. Manage this loan manually.';
  if (!report.closed && time - report.attempt > 120) {
    return 'No recent worker check. Check Blend manually now.';
  }
  return reasons[report.code];
}
