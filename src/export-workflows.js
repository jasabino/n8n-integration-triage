import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { buildWorkflow } from './workflow.js';

const directory = new URL('../dist/', import.meta.url);
const file = 'integration-triage.json';
const graph = buildWorkflow({ ollamaModel: process.env.OLLAMA_MODEL?.trim() || undefined });
const validation = graph.validate();
if (!validation.valid) {
  throw new Error(`Invalid workflow ${file}\n${JSON.stringify(validation.errors, null, 2)}`);
}

await mkdir(directory, { recursive: true });
await writeFile(new URL(file, directory), JSON.stringify(graph.toJSON(), null, 2) + '\n');

for (const legacyFile of ['integration-triage-ai.json', 'runbook-lookup.json']) {
  try {
    await unlink(new URL(legacyFile, directory));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
}

console.log(`Exported dist/${file}`);
