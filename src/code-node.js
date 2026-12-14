import { node } from '@n8n/workflow-sdk';

export function codeNode(name, jsCode, position) {
  return node({
    type: 'n8n-nodes-base.code',
    version: 2,
    config: {
      name,
      position,
      parameters: { mode: 'runOnceForAllItems', jsCode },
    },
  });
}
