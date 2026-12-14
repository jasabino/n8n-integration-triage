import { spawnSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

function sendCase(incident, { port, published }) {
  const route = published ? 'webhook' : 'webhook-test';
  const url = `http://localhost:${port}/${route}/integration-triage`;
  const result = spawnSync('curl', [
    '--silent', '--show-error', '--fail-with-body',
    '--noproxy', 'localhost', '--max-time', '30',
    '--header', 'Content-Type: application/json',
    '--data-binary', '@-', '--write-out', '\nHTTP %{http_code}\n',
    url,
  ], {
    input: JSON.stringify(incident),
    encoding: 'utf8',
    stdio: ['pipe', 'pipe', 'inherit'],
  });

  if (result.error) throw result.error;
  process.stdout.write(result.stdout);
  const statusLine = '\nHTTP 202\n';
  if (result.status === 0 && result.stdout.endsWith(statusLine)) {
    const response = JSON.parse(result.stdout.slice(0, -statusLine.length));
    if (typeof response.reviewUrl === 'string') {
      console.log(`Open this execution's review form: ${response.reviewUrl}`);
    }
  }
  return result.status ?? 1;
}

try {
  const { positionals, values } = parseArgs({
    options: { published: { type: 'boolean' } },
    allowPositionals: true,
  });

  if (positionals.length !== 1) {
    throw new Error('Usage: npm run case:send -- <case-id> [--published]');
  }

  const cases = JSON.parse(await readFile(new URL('../fixtures/response-cases.json', import.meta.url), 'utf8'));
  const [id] = positionals;
  const incident = cases.find(entry => entry.id === id.toUpperCase());
  if (!incident) {
    throw new Error(`Unknown case "${id}". Available cases: ${cases.map(entry => entry.id).join(', ')}.`);
  }

  const port = Number(process.env.N8N_LOCAL_PORT || '5678');
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error('N8N_LOCAL_PORT must be an integer from 1 to 65535.');
  }

  process.exitCode = sendCase(incident, { port, published: values.published });
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
