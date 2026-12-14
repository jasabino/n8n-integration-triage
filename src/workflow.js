import { node, switchCase, trigger, workflow } from '@n8n/workflow-sdk';
import { buildAgent } from './agent.js';
import { codeNode } from './code-node.js';
import { buildReviewPath } from './human-review.js';
import { validateOperationResult } from './operation-input.js';
import { classifyResult } from './retry-policy.js';
import { orderLookupCode, orderRunbook } from './runbook.js';

const classificationName = 'Classify operation result';
const evidenceName = 'Evaluate order evidence';

function routeByAction(name, actions, position) {
  return switchCase({
    version: 3.2,
    config: {
      name,
      position,
      parameters: {
        rules: { values: actions.map(action => ({
          conditions: {
            options: { caseSensitive: true, typeValidation: 'strict', version: 2 },
            conditions: [{
              id: action,
              leftValue: '={{ $json.policy.action }}',
              rightValue: action,
              operator: { type: 'string', operation: 'equals' },
            }],
            combinator: 'and',
          },
          renameOutput: true,
          outputKey: action,
        })) },
      },
    },
  });
}

export function buildWorkflow({ ollamaModel } = {}) {
  const receive = trigger({
    type: 'n8n-nodes-base.webhook',
    version: 2.1,
    config: {
      name: 'Receive operation result',
      webhookId: '6d375d42-8e3f-4ba2-9672-466ecddf8741',
      position: [0, 200],
      parameters: { httpMethod: 'POST', path: 'integration-triage', responseMode: 'responseNode' },
    },
  });

  const classify = codeNode(classificationName, `
const validateOperationResult = ${validateOperationResult.toString()};
const classifyResult = ${classifyResult.toString()};
${orderLookupCode}
const event = $input.first().json.body;
const error = validateOperationResult(event);
if (error) return [{ json: { httpStatus: 400, response: { error }, policy: { action: 'invalid' } } }];

const policy = classifyResult(event);
const lookup = policy.action === 'verify_order' ? findOrder(orderCatalog, event.externalReference) : null;
const response = { operationId: event.id, executionId: $execution.id, ...policy };
if (lookup && lookup.status !== 'found') response.reviewUrl = $execution.resumeFormUrl;
return [{ json: { event, policy, lookup, response, httpStatus: policy.action === 'none' ? 200 : 202 } }];
`, [220, 200]);

  const respond = node({
    type: 'n8n-nodes-base.respondToWebhook',
    version: 1.4,
    config: {
      name: 'Acknowledge triage action',
      position: [440, 200],
      parameters: {
        respondWith: 'json',
        responseBody: '={{ $json.response }}',
        options: { responseCode: '={{ $json.httpStatus }}' },
      },
    },
  });

  const escalate = codeNode('Escalate to Integrations (demo)', `
const { event, policy, review } = $input.first().json;
return [{ json: {
  outcome: 'escalation_planned',
  implementation: 'pending',
  operationId: event.id,
  assignedTeam: 'Integrations',
  reason: policy.reason,
  review,
} }];
`, [2640, 580]);
  const close = codeNode('Close without replay', `
const { event, policy, lookup, review } = $input.first().json;
return [{ json: {
  operationId: event.id,
  outcome: 'order_already_exists',
  reason: policy.reason,
  orderId: lookup?.orderId,
  externalReference: event.externalReference,
  review,
} }];
`, [2200, 760]);

  const requestRetry = codeNode('Trigger retry (demo)', `
const { event, policy, review } = $input.first().json;
return [{ json: {
  outcome: 'retry_planned',
  implementation: 'pending',
  operationId: event.id,
  attempt: event.attempt + 1,
  notBefore: new Date(Date.now() + policy.delaySeconds * 1000).toISOString(),
  reason: policy.reason,
  review,
} }];
`, [2200, 160]);

  const evaluateEvidence = codeNode(evidenceName, `
const state = $(${JSON.stringify(classificationName)}).first().json;
const agent = $input.first().json;
const hasToolEvidence = Array.isArray(agent.intermediateSteps) &&
  agent.intermediateSteps.some(step => step.action?.tool === 'get_order_evidence' &&
    step.action.toolInput?.externalReference === state.event.externalReference &&
    String(step.observation).includes(${JSON.stringify(orderRunbook.runbookId)}));
const agentSummary = hasToolEvidence && typeof agent.output === 'string'
  ? agent.output.replace(/<[^>]*>/g, '') : '';
const policy = state.lookup.status === 'found'
  ? { action: 'close', reason: 'catalog_confirmed_order' }
  : { action: 'review', reason: 'catalog_' + state.lookup.status };
return [{ json: { ...state, policy, agentSummary } }];
`, [1100, 420]);

  const reviewRouting = routeByAction('Route review decision', ['close', 'replay', 'escalate'], [1960, 520])
    .onCase(0, close)
    .onCase(1, requestRetry)
    .onCase(2, escalate);
  const evidenceRouting = routeByAction('Route order evidence', ['close', 'review'], [1320, 420])
    .onCase(0, close)
    .onCase(1, buildReviewPath(evidenceName, reviewRouting));
  const orderPath = buildAgent({ ollamaModel }).to(evaluateEvidence).to(evidenceRouting);

  const route = routeByAction('Route triage action', ['escalate', 'replay', 'verify_order'], [660, 200])
    .onCase(0, escalate)
    .onCase(1, requestRetry)
    .onCase(2, orderPath);

  return workflow('triage-local', 'Integration Failure Triage & Safe Replay', {
    settings: { executionOrder: 'v1', saveManualExecutions: true },
  })
    .add(receive).to(classify).to(respond).to(route);
}
