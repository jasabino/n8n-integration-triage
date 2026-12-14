# Integration Failure Triage & Safe Replay

A local n8n demo for on-call integration support engineers. It processes an HTTP operation result, shows which retries it would request, and asks for human review when replaying an order creation could produce a duplicate. An escalation shows the intended assignment to Integrations.

## Run locally

Use Node.js 24 LTS, npm, Docker with Compose, and curl.

```sh
cp -n .env.example .env
npm ci
npm run local:setup
```

Open [Integration Failure Triage & Safe Replay](http://localhost:5678/workflow/triage-local). Sign in with an account on this local n8n instance. The account is stored in the `n8n_data` volume, and a fresh volume prompts you to create an owner. Docker Compose needs neither a username nor a password in `.env`. n8n's optional managed-owner settings apply at server startup and explicitly manage the account. This project uses the normal n8n sign-in. [n8n instance owner settings](https://docs.n8n.io/deploy/host-n8n/configure-n8n/manage-settings-using-environment-variables/#instance-owner)

Setup starts n8n, then reimports the generated workflow under the same ID. It replaces edits made in the n8n canvas. Make persistent workflow changes in the source files.

## Local AI with Ollama

Set `OLLAMA_MODEL=qwen3:1.7b` in `.env`, then run:

```sh
npm run local:setup
```

Setup starts Ollama, downloads and caches the model on the first run, and configures the agent to reach `http://ollama:11434` on the private Compose network. Leave `OLLAMA_MODEL` empty to use deterministic catalog evidence and the built-in RB-07 instructions alone. [Qwen3 model card](https://ollama.com/library/qwen3:1.7b)

The agent's read-only tool, `get_order_evidence`, searches the [synthetic order catalog](fixtures/orders.json) by external reference and returns the lookup result with RB-07. The reviewer sees the agent's summary when the tool returns evidence for the requested reference. In **Executions**, open **Gather context for human review** to inspect the tool call and its result.

To stop the stack, including the optional Ollama container, while retaining the volumes:

```sh
docker compose --profile ollama down
```

## Try the demo

In the editor, click **Execute workflow** on the canvas and send one fixture per run. Use `--published` to send to the production webhook after publishing the workflow.

```sh
npm run case:send -- C02
npm run case:send -- C05-FOUND
npm run case:send -- C05
```

These three runs show a retry request, a duplicate avoided, and an ambiguous order that needs review. For C05, open the `reviewUrl` printed by the command. Refresh the link if the agent is still gathering evidence. Look in **Executions** for the final outcome. The HTTP response acknowledges the initial action, while reviews and demo outputs continue in n8n.

| Fixture | Initial result | Expected outcome |
| --- | --- | --- |
| C01 | GET 200 | **Success · No action** |
| C02 | POST 429 with provider deduplication | Plan a retry eligible after 30 seconds |
| C03 | GET 503 on attempt 2 | Plan attempt 3, eligible after 10 seconds |
| C04 | GET 401 | Plan escalation with reason `check_credentials` |
| C05 | POST 503 for order creation, reference missing | Open human review |
| C05-FOUND | POST 503 for order creation, exact reference found | End with `order_already_exists` |
| C06 | GET 503 on attempt 3 | Plan escalation with reason `retry_budget_exhausted` |

**Success · No action.** C01 returns HTTP 200 with `action: "none"` and `reason: "succeeded"`. The router has no branch for `none`, so the execution ends there without a retry request, support case, or human review.

### Human review

- **I confirmed the order exists** closes the execution without replay.
- **I verified the original request was not applied** requires a description of independent verification. The workflow reapplies the retry policy and shows the retry it would request if still eligible.
- **I could not confirm the order status** plans an escalation to Integrations. The same happens when the five-minute review expires.

Only a unique, exact catalog match resolves the order automatically. A missing or ambiguous match goes to the reviewer. The lookup, policy, and recorded human decision control the action. [RFC 9110 on retrying non-idempotent methods](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2)

C05 illustrates the decision boundary. The catalog cannot confirm whether the order exists, so the reviewer decides how to proceed. Selecting **I could not confirm the order status** produces an escalation plan for Integrations with no retry.

## Webhook contract

POST one JSON object to `/webhook-test/integration-triage`, or to `/webhook/integration-triage` for the published workflow. The endpoint is bound to the local machine through Docker Compose.

| Field | Meaning |
| --- | --- |
| `id` | Stable operation identifier. Used to identify the operation in the demo output. |
| `method`, `status`, `attempt` | Uppercase HTTP method, integer HTTP status, and one-based attempt. |
| `retryAfterSeconds` | Nonnegative integer server delay. Required for HTTP 429 to qualify for replay. |
| `idempotencyKey`, `providerHonorsKey` | Trusted replay evidence for a write. The workflow requires a nonempty key and an explicit provider guarantee. |
| `operation`, `externalReference` | Set `operation` to `create_order` for a POST that could create a duplicate order. An external reference is required for this operation. |

A successful input returns HTTP 200 with action `none`. Actionable inputs return HTTP 202 with `operationId`, `executionId`, `action`, and `reason`, plus `delaySeconds` or `reviewUrl` when applicable. Invalid inputs return HTTP 400. Send synthetic metadata only, since n8n can store requests in execution history.

HTTP 429 and 503 can qualify for a retry, with at most three total attempts. The delay is the larger of the server guidance and 5 or 10 seconds of backoff. Delays over five minutes are escalated. **Trigger retry (demo)** outputs `retry_planned`, the next attempt, and a `notBefore` timestamp. **Escalate to Integrations (demo)** outputs `escalation_planned`, the assigned team, and the reason. Both nodes mark their implementation as `pending`. Their output appears in n8n's execution history. Connecting a retry workflow or ticketing system is future work.

## Development

### Project files

| File | Responsibility |
| --- | --- |
| [`src/workflow.js`](src/workflow.js) | Assembles the n8n graph, including the webhook, routing, and the terminal demo actions. |
| [`src/operation-input.js`](src/operation-input.js) | Validates incoming operation results before triage. |
| [`src/retry-policy.js`](src/retry-policy.js) | Classifies the result and determines replay eligibility, delay, or escalation. |
| [`src/human-review.js`](src/human-review.js) | Defines the review form and maps the decision or timeout to the next action. |
| [`src/agent.js`](src/agent.js) | Defines the chat model, evidence tool, and agent prompt. |
| [`src/runbook.js`](src/runbook.js) | Defines RB-07 and shares the exact-match order lookup between the workflow and the agent tool. |
| [`src/code-node.js`](src/code-node.js) | Creates SDK Code nodes with the shared version and execution mode, and embeds the JavaScript each node runs. |
| [`src/export-workflows.js`](src/export-workflows.js) | Validates the workflow with the SDK and writes the importable JSON. |
| [`scripts/setup-local.js`](scripts/setup-local.js) | Starts the local stack and imports the generated workflow under its existing ID. |
| [`scripts/cases.js`](scripts/cases.js) | Finds a fixture by ID, sends it to the webhook with curl, and prints the HTTP response and any review link. |
| [`fixtures/response-cases.json`](fixtures/response-cases.json) | Contains the sample webhook payloads for the demo and tests. |
| [`fixtures/orders.json`](fixtures/orders.json) | Contains synthetic orders used for exact-match lookups. |
| [`test/workflow.test.js`](test/workflow.test.js) | Exercises the policy, evidence lookup, human review, and terminal demo outputs. |
| [`compose.yaml`](compose.yaml) and [`.env.example`](.env.example) | Define the local containers and document their configuration. |

### Build the workflow

```sh
npm ci
npm run build
```

The build validates the workflow graph and generates `dist/integration-triage.json`, an importable n8n workflow. It runs without Docker. Use `npm run local:setup` to build and import it into the local n8n instance.

### Run the tests

```sh
npm test
```

Node.js runs the test suite against the fixtures and JavaScript embedded in the generated nodes. The terminal prints each test result and the pass/fail totals. A failure exits with a nonzero status. The tests run without Docker and produce no files or workflow exports.
