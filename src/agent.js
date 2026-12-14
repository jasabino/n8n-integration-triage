import { languageModel, node, tool } from '@n8n/workflow-sdk';
import { runbookToolCode } from './runbook.js';

export function buildAgent({ ollamaModel = 'qwen3:1.7b' }) {
  const model = languageModel({
    type: '@n8n/n8n-nodes-langchain.lmChatOllama',
    version: 1,
    config: {
      name: 'Ollama Chat Model',
      disabled: true,
      position: [950, 620],
      parameters: {
        model: ollamaModel,
        options: {
          temperature: 0,
          numCtx: 4096,
          numPredict: 512,
          ...(ollamaModel.startsWith('qwen3:') ? { think: false } : {}),
        },
      },
    },
  });
  const runbook = tool({
    type: '@n8n/n8n-nodes-langchain.toolCode',
    version: 1.3,
    config: {
      name: 'get_order_evidence',
      position: [1100, 620],
      parameters: {
        description: 'Read RB-07 and find an order by its exact external reference in the demo catalog.',
        language: 'javaScript',
        jsCode: runbookToolCode,
        specifyInputSchema: true,
        schemaType: 'fromJson',
        jsonSchemaExample: '{"externalReference":"DEMO-REF-005"}',
      },
    },
  });
  return node({
    type: '@n8n/n8n-nodes-langchain.agent',
    version: 3.1,
    config: {
      name: 'Gather context for human review',
      disabled: true,
      onError: 'continueRegularOutput',
      position: [950, 420],
      parameters: {
        promptType: 'define',
        text: '={{ "Look up the order and RB-07 for external reference " + $json.event.externalReference + "." }}',
        options: {
          returnIntermediateSteps: true,
          maxIterations: 3,
          systemMessage: 'Call get_order_evidence with the exact external reference. Summarize RB-07 and the lookup result in two short sentences. A missing match leaves the order status unknown. Report only tool evidence. The workflow and reviewer decide whether to replay or escalate.',
        },
      },
      subnodes: { model, tools: [runbook] },
    },
  });
}
