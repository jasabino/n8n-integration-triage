import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

function compose(args, options) {
  const result = spawnSync('docker', ['compose', ...args], { encoding: 'utf8', ...options });
  if (result.error) throw result.error;
  return result;
}

function importIntoN8n(type, data) {
  const result = compose([
    'exec', '-T', 'n8n', 'sh', '-ec',
    'umask 077; file=$(mktemp); trap \'rm -f "$file"\' EXIT; cat > "$file"; n8n "$1" --input="$file"',
    'import-local', `import:${type}`,
  ], { input: JSON.stringify(data) });

  if (result.status !== 0 || !result.stdout.includes('Successfully imported')) {
    throw new Error(`n8n could not import the local ${type}. Check the n8n logs for details.`);
  }
}

const workflow = JSON.parse(await readFile(new URL('../dist/integration-triage.json', import.meta.url), 'utf8'));
const ollamaModel = process.env.OLLAMA_MODEL?.trim();
const services = ollamaModel ? ['n8n', 'ollama'] : ['n8n'];
const started = compose(['up', '-d', '--wait', '--wait-timeout', '90', ...services], { stdio: 'inherit' });
if (started.status !== 0) throw new Error('Docker Compose could not start a healthy n8n service.');

if (ollamaModel) {
  const installed = compose(['exec', '-T', 'ollama', 'ollama', 'show', ollamaModel]);
  if (installed.status !== 0) {
    const pulled = compose(['exec', '-T', 'ollama', 'ollama', 'pull', ollamaModel], { stdio: 'inherit' });
    if (pulled.status !== 0) throw new Error(`Ollama could not download ${ollamaModel}.`);
  }

  const credential = { id: 'triage-ollama-local', name: 'Triage Ollama (Docker)' };
  importIntoN8n('credentials', [{ ...credential, type: 'ollamaApi', data: { baseUrl: 'http://ollama:11434' } }]);

  const model = workflow.nodes.find(node => node.name === 'Ollama Chat Model');
  const agent = workflow.nodes.find(node => node.name === 'Gather context for human review');
  model.credentials = { ollamaApi: credential };
  model.disabled = false;
  agent.disabled = false;
}

importIntoN8n('workflow', workflow);
console.log('Imported the generated workflow.');
console.log(`Open workflow: http://localhost:${process.env.N8N_LOCAL_PORT || '5678'}/workflow/${workflow.id}`);
