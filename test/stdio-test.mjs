// Step-2 test: a real MCP SDK client over stdio.
// Spawns `node server.js --stdio`, performs initialize (via connect),
// tools/list, and one call per tool, then diffs get_identity and
// get_profile against the step-1 loader output saved in
// test-output/step1-token<id>.json.
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_ID = Number(process.env.APED_TOKEN_ID || 367);

const expected = JSON.parse(
  await readFile(path.join(RUNTIME_DIR, 'test-output', `step1-token${TOKEN_ID}.json`), 'utf8'),
);

const transport = new StdioClientTransport({
  command: 'node',
  args: [path.join(RUNTIME_DIR, 'server.js'), '--stdio'],
  env: { ...process.env, APED_TOKEN_ID: String(TOKEN_ID) },
  stderr: 'inherit',
});
const client = new Client({ name: 'aped-stdio-test', version: '0.1.0' });
await client.connect(transport);
console.log(`connected: server=${client.getServerVersion()?.name} token=${TOKEN_ID}`);

const { tools } = await client.listTools();
const toolNames = tools.map((t) => t.name).sort();
console.log('tools/list:', toolNames.join(', '));
const EXPECTED_TOOLS = ['get_agent_file', 'get_capabilities', 'get_identity', 'get_profile', 'get_wallet_balances'];
let fail = 0;
if (JSON.stringify(toolNames) !== JSON.stringify(EXPECTED_TOOLS)) {
  console.log(`FAIL: tool set mismatch, expected ${EXPECTED_TOOLS.join(', ')}`);
  fail = 1;
} else {
  console.log('tool set: MATCH (exactly the five read-only tools, no write/switch tools)');
}

function parseCall(result) {
  if (result.isError) throw new Error(`tool returned error: ${result.content?.[0]?.text}`);
  return JSON.parse(result.content[0].text);
}

for (const name of EXPECTED_TOOLS) {
  const out = parseCall(await client.callTool({ name, arguments: {} }));
  console.log(`--- ${name} ---`);
  console.log(JSON.stringify(out, null, 2));
  if (name === 'get_identity') {
    for (const field of ['owner', 'wallet', 'agentId', 'agentRegistry', 'agentURI']) {
      if (out[field] !== expected[field]) {
        console.log(`FAIL: get_identity.${field} = ${out[field]}, step-1 loader said ${expected[field]}`);
        fail = 1;
      }
    }
    if (JSON.stringify(out.profile) !== JSON.stringify(expected.profile)) {
      console.log('FAIL: get_identity.profile differs from step-1 loader output');
      fail = 1;
    }
    if (JSON.stringify(out.unsetProfileKeys) !== JSON.stringify(expected.unsetProfileKeys)) {
      console.log('FAIL: get_identity.unsetProfileKeys differs from step-1 loader output');
      fail = 1;
    }
    console.log('get_identity vs step-1 loader: compared owner/wallet/agentId/registry/agentURI/profile/unsetKeys');
  }
  if (name === 'get_profile') {
    if (JSON.stringify(out.profile) !== JSON.stringify(expected.profile)) {
      console.log('FAIL: get_profile.profile differs from step-1 loader output');
      fail = 1;
    } else {
      console.log('get_profile vs step-1 loader: MATCH');
    }
  }
  if (name === 'get_capabilities') {
    const on = Object.entries(out.capabilities).filter(([, v]) => v).map(([k]) => k);
    console.log(`capabilities on: ${on.join(', ') || '(none)'}`);
  }
}

await client.close();
console.log(fail ? 'STDIO TEST: FAIL' : 'STDIO TEST: PASS');
process.exit(fail);
