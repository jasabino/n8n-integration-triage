// Keep this function self-contained so n8n Code nodes can run the same policy.
export function classifyResult(event, { verifiedNotApplied = false } = {}) {
  const { method, status, attempt, retryAfterSeconds, operation } = event;
  const escalate = reason => ({ action: 'escalate', reason });

  if (status >= 200 && status < 300) return { action: 'none', reason: 'succeeded' };
  if (status === 401) return escalate('check_credentials');
  if (status !== 429 && status !== 503) return escalate('non_retryable_status');
  if (attempt >= 3) return escalate('retry_budget_exhausted');

  const validDelay = Number.isSafeInteger(retryAfterSeconds) && retryAfterSeconds >= 0;
  if ((status === 429 || retryAfterSeconds !== undefined) && !validDelay) {
    return escalate('invalid_retry_after');
  }

  const delaySeconds = Math.max(5 * 2 ** (attempt - 1), retryAfterSeconds ?? 0);
  if (delaySeconds > 300) return escalate('retry_delay_exceeds_demo_limit');

  const providerDeduplicates = typeof event.idempotencyKey === 'string' &&
    event.idempotencyKey.trim().length > 0 && event.providerHonorsKey === true;
  if (method === 'GET' || providerDeduplicates) {
    return { action: 'replay', reason: status === 429 ? 'rate_limited' : 'service_unavailable', delaySeconds };
  }

  if (operation !== 'create_order') return escalate('replay_safety_unverified');
  if (verifiedNotApplied) return { action: 'replay', reason: 'not_applied_verified', delaySeconds };
  return { action: 'verify_order', reason: 'duplicate_order_risk' };
}
