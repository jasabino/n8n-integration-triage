// Embedded in the webhook's n8n Code node.
export function validateOperationResult(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return 'Send one operation result as a JSON object.';
  }

  const { id, method, status, attempt, operation, externalReference } = body;
  const isReference = value => typeof value === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(value);

  if (!isReference(id)) return 'id must be a nonempty operation identifier.';
  if (typeof method !== 'string' || !/^[A-Z]{1,16}$/.test(method)) {
    return 'method must be an uppercase HTTP method.';
  }
  if (!Number.isInteger(status) || status < 100 || status > 599) {
    return 'status must be an integer HTTP status from 100 to 599.';
  }
  if (!Number.isSafeInteger(attempt) || attempt < 1) return 'attempt must be a positive integer.';
  if (externalReference !== undefined && !isReference(externalReference)) {
    return 'externalReference must be a nonempty reference identifier.';
  }
  if (operation === 'create_order' && (method !== 'POST' || !externalReference)) {
    return 'A create_order result requires POST and an externalReference.';
  }
  return null;
}
