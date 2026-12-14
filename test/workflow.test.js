import assert from 'node:assert/strict';
import test from 'node:test';
import cases from '../fixtures/response-cases.json' with { type: 'json' };
import { findOrder } from '../src/runbook.js';
import { buildWorkflow } from '../src/workflow.js';

const graph = buildWorkflow().toJSON();
const findNode = name => graph.nodes.find(node => node.name === name);
const compile = (name, ...args) => new Function(...args, findNode(name).parameters.jsCode);
const item = json => ({ first: () => ({ json }) });
const execution = { id: 'test-execution', resumeFormUrl: 'http://localhost/form-waiting/test' };
const classify = compile('Classify operation result', '$input', '$execution');
const submit = body => classify(item({ body }), execution)[0].json;
const fixture = id => cases.find(entry => entry.id === id);
const nodeData = (expected, json) => name => {
  assert.equal(name, expected);
  return item(json);
};

test('fixtures route operation results without confusing the operation with a support case', () => {
  const expected = {
    C01: [200, 'none', 'succeeded'],
    C02: [202, 'replay', 'rate_limited'],
    C03: [202, 'replay', 'service_unavailable'],
    C04: [202, 'escalate', 'check_credentials'],
    C05: [202, 'verify_order', 'duplicate_order_risk'],
    C06: [202, 'escalate', 'retry_budget_exhausted'],
    'C05-FOUND': [202, 'verify_order', 'duplicate_order_risk'],
  };

  for (const event of cases) {
    const { httpStatus, response } = submit(event);
    assert.deepEqual([httpStatus, response.action, response.reason], expected[event.id]);
    assert.equal(response.executionId, execution.id);
    assert.equal(response.operationId, event.id);
    assert.equal(response.idempotencyKey, undefined);
    assert.equal(response.reviewUrl, event.id === 'C05' ? execution.resumeFormUrl : undefined);
  }

  assert.equal(submit(fixture('C02')).response.delaySeconds, 30);
  assert.equal(submit(fixture('C03')).response.delaySeconds, 10);
});

test('rejects invalid requests and escalates unsafe or out-of-budget operations', () => {
  const base = fixture('C05');
  for (const input of [null, [base], { ...base, status: '503' }, { ...base, attempt: 0 },
    { ...base, id: '<script>' }, { ...base, externalReference: undefined }]) {
    assert.equal(submit(input).httpStatus, 400);
  }

  assert.equal(submit({ ...base, status: 429 }).policy.reason, 'invalid_retry_after');
  assert.equal(submit({ ...base, attempt: 3 }).policy.reason, 'retry_budget_exhausted');
  assert.equal(submit({ ...base, retryAfterSeconds: 301 }).policy.reason, 'retry_delay_exceeds_demo_limit');
  assert.equal(submit({ ...base, operation: undefined, idempotencyKey: 'key' }).policy.reason, 'replay_safety_unverified');
});

test('the catalog requires a unique exact external reference', () => {
  const catalog = [{ externalReference: 'ABC', orderId: 'DEMO-1' }];
  assert.deepEqual(findOrder(catalog, 'ABC'), { status: 'found', orderId: 'DEMO-1' });
  assert.equal(findOrder(catalog, 'abc').status, 'not_found');
  assert.equal(findOrder([...catalog, { ...catalog[0], orderId: 'DEMO-2' }], 'ABC').status, 'ambiguous');
});

test('the agent tool returns the same RB-07 evidence and cannot decide the route', () => {
  const lookup = new Function('query', findNode('get_order_evidence').parameters.jsCode);
  const externalReference = fixture('C05-FOUND').externalReference;
  const toolResult = JSON.parse(lookup({ externalReference }));
  assert.equal(toolResult.runbookId, 'RB-07');
  assert.deepEqual(toolResult.lookup, submit(fixture('C05-FOUND')).lookup);

  const evaluate = compile('Evaluate order evidence', '$input', '$');
  const evaluateState = (id, model) => evaluate(item(model), nodeData('Classify operation result', submit(fixture(id))))[0].json;
  assert.equal(evaluateState('C05-FOUND', { output: 'The order was missing.' }).policy.action, 'close');
  assert.equal(evaluateState('C05', { output: 'The order exists.' }).policy.action, 'review');
  assert.equal(evaluateState('C05', {}).agentSummary, '');
  const model = {
    output: 'RB-07 found the order.',
    intermediateSteps: [{
      action: { tool: 'get_order_evidence', toolInput: { externalReference } },
      observation: 'RB-07 found an exact match.',
    }],
  };
  assert.equal(evaluateState('C05-FOUND', model).agentSummary, model.output);
  assert.equal(evaluateState('C05', model).agentSummary, '');
});

test('review requires independent evidence for replay and escalates on timeout', () => {
  const [decision, evidence] = findNode('Human Review').parameters.formFields.values;
  const [exists, verified, unknown] = decision.fieldOptions.values.map(option => option.option);
  const record = compile('Record review decision', '$input', '$');
  const decide = (submission, event = fixture('C05')) =>
    record(item(submission), nodeData('Evaluate order evidence', { event }))[0].json;

  assert.equal(decide({ [decision.fieldLabel]: exists }).policy.action, 'close');
  assert.equal(decide({ [decision.fieldLabel]: verified, [evidence.fieldLabel]: '   ' }).policy.reason, 'verification_evidence_missing');
  const proof = { [decision.fieldLabel]: verified, [evidence.fieldLabel]: 'Provider journal confirmed no commit.' };
  const authorized = decide(proof);
  assert.equal(authorized.policy.reason, 'not_applied_verified');
  assert.equal(authorized.review.evidence, proof[evidence.fieldLabel]);
  assert.equal(decide(proof, { ...fixture('C05'), attempt: 3 }).policy.reason, 'retry_budget_exhausted');
  assert.equal(decide({ [decision.fieldLabel]: unknown }).policy.reason, 'order_status_unconfirmed');
  assert.equal(decide({}).policy.reason, 'review_timed_out');
  assert.equal(findNode('Human Review').parameters.limitWaitTime, true);
});

test('retry and escalation end with local demo output', () => {
  const routes = graph.connections;
  const retryName = 'Trigger retry (demo)';
  const escalationName = 'Escalate to Integrations (demo)';
  assert.equal(routes['Route triage action'].main[1][0].node, retryName);
  assert.equal(routes['Route review decision'].main[1][0].node, retryName);
  assert.equal(routes[retryName], undefined);
  assert.equal(routes[escalationName], undefined);
  const retry = compile(retryName, '$input')(item(submit(fixture('C02'))))[0].json;
  assert.equal(retry.outcome, 'retry_planned');
  assert.equal(retry.implementation, 'pending');
  assert.equal(retry.attempt, 2);
  assert.ok(Date.parse(retry.notBefore) > Date.now());
  const escalation = compile(escalationName, '$input')(item(submit(fixture('C04'))))[0].json;
  assert.equal(escalation.outcome, 'escalation_planned');
  assert.equal(escalation.implementation, 'pending');
  assert.equal(escalation.assignedTeam, 'Integrations');
  assert.ok(!graph.nodes.some(node => node.type === 'n8n-nodes-base.httpRequest'));
});

test('Ollama is optional and uses the tool-capable execution order', () => {
  assert.equal(findNode('Ollama Chat Model').disabled, true);
  assert.equal(graph.settings.executionOrder, 'v1');
  const configured = buildWorkflow({ ollamaModel: 'qwen3:4b' }).toJSON();
  assert.equal(configured.nodes.find(node => node.name === 'Ollama Chat Model').parameters.model, 'qwen3:4b');
  assert.equal(configured.connections.get_order_evidence.ai_tool[0][0].node, 'Gather context for human review');
});
