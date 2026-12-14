import { node } from '@n8n/workflow-sdk';
import { codeNode } from './code-node.js';
import { orderRunbook } from './runbook.js';
import { classifyResult } from './retry-policy.js';

const decisionField = 'Decision';
const evidenceField = 'Verification evidence';
const confirmedExists = 'I confirmed the order exists';
const verifiedNotApplied = 'I verified the original request was not applied';
const stillUnknown = 'I could not confirm the order status';

export function resolveReview(submission, event, fields) {
  const choice = submission[fields.decisionField];
  const evidence = typeof submission[fields.evidenceField] === 'string'
    ? submission[fields.evidenceField].trim().slice(0, 1000)
    : '';
  const review = { choice: choice ?? null, evidence };
  if (choice === fields.confirmedExists) {
    return { review, policy: { action: 'close', reason: 'reviewer_confirmed_order' } };
  }
  if (choice === fields.verifiedNotApplied && evidence) {
    return { review, policy: classifyResult(event, { verifiedNotApplied: true }) };
  }

  let reason = 'order_status_unconfirmed';
  if (!Object.hasOwn(submission, fields.decisionField)) reason = 'review_timed_out';
  else if (choice === fields.verifiedNotApplied) reason = 'verification_evidence_missing';
  return { review, policy: { action: 'escalate', reason } };
}

export function buildReviewPath(evidenceNodeName, routing) {
  const source = `$(${JSON.stringify(evidenceNodeName)}).first().json`;
  const form = node({
    type: 'n8n-nodes-base.wait',
    version: 1.1,
    config: {
      name: 'Human Review',
      position: [1520, 520],
      parameters: {
        resume: 'form',
        formTitle: '={{ "Review order " + $json.event.externalReference }}',
        formDescription: `={{ "Catalog lookup: " + $json.lookup.status + ". " + ${JSON.stringify(orderRunbook.runbookId + '. ' + orderRunbook.instructions)} + ($json.agentSummary ? ${JSON.stringify('\n\nAgent summary\n')} + $json.agentSummary : '') }}`,
        formFields: { values: [
          {
            fieldLabel: decisionField,
            fieldType: 'dropdown',
            requiredField: true,
            fieldOptions: { values: [confirmedExists, verifiedNotApplied, stillUnknown].map(option => ({ option })) },
          },
          { fieldLabel: evidenceField, fieldType: 'textarea', placeholder: 'Required to verify the original request was not applied' },
        ] },
        limitWaitTime: true,
        limitType: 'afterTimeInterval',
        resumeAmount: 5,
        resumeUnit: 'minutes',
        options: { appendAttribution: false },
      },
    },
  });
  const record = codeNode('Record review decision', `
const classifyResult = ${classifyResult.toString()};
const resolveReview = ${resolveReview.toString()};
const state = ${source};
const fields = ${JSON.stringify({ decisionField, evidenceField, confirmedExists, verifiedNotApplied })};
const decision = resolveReview($input.first().json, state.event, fields);
return [{ json: { ...state, ...decision } }];
`, [1740, 520]);

  return form.to(record).to(routing);
}
