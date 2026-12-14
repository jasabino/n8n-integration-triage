import orders from '../fixtures/orders.json' with { type: 'json' };

export const orderRunbook = {
  runbookId: 'RB-07',
  instructions: 'Search for the exact external reference. An exact, unique match closes the result without replay. A missing or ambiguous match requires independent verification. Replay only after the reviewer verifies the original request was not applied and the policy still allows it. Escalate when the outcome remains unknown.',
};

export function findOrder(catalog, externalReference) {
  const matches = catalog.filter(order => order.externalReference === externalReference);
  if (matches.length === 0) return { status: 'not_found' };
  if (matches.length > 1) return { status: 'ambiguous' };
  return { status: 'found', orderId: matches[0].orderId };
}

// Both the policy and the read-only agent tool use the same immutable demo snapshot.
export const orderLookupCode = `const findOrder = ${findOrder.toString()};
const orderCatalog = ${JSON.stringify(orders)};`;

export const runbookToolCode = `${orderLookupCode}
return JSON.stringify({
  ...${JSON.stringify(orderRunbook)},
  lookup: findOrder(orderCatalog, query.externalReference),
});`;
