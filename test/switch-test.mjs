// Step-3 test: the owner-switch discipline.
//   1. Baseline: get_capabilities reports only the identity baseline on.
//   2. A client attempts to flip a switch over MCP (calls tools that do
//      not exist: set_capability / set_capabilities / update_config).
//      Every attempt must fail, the config file must be byte-identical
//      afterwards, and a fresh get_capabilities must be unchanged.
//   3. The OWNER edits capabilities.json by hand (this script writes the
//      file exactly as an owner would), restarts the server, and
//      get_capabilities must show exactly that one dummy capability on.
//   4. Flip it back, restart: all dummy capabilities off again.
// The original capabilities.json is restored byte-for-byte at the end.
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CONFIG_PATH = path.join(RUNTIME_DIR, 'capabilities.json');
const originalBytes = await readFile(CONFIG_PATH);
const originalHash = createHash('sha256').update(originalBytes).digest('hex');

let fail = 0;
const check = (label, ok) => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}`);
  if (!ok) fail = 1;
};

async function withServer(fn) {
  const transport = new StdioClientTransport({
    command: 'node',
    args: [path.join(RUNTIME_DIR, 'server.js'), '--stdio'],
    env: { ...process.env, APED_TOKEN_ID: '367' },
    stderr: 'pipe',
  });
  const client = new Client({ name: 'aped-switch-test', version: '0.1.0' });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

async function capabilities(client) {
  const res = await client.callTool({ name: 'get_capabilities', arguments: {} });
  return JSON.parse(res.content[0].text).capabilities;
}

function onList(caps) {
  return Object.entries(caps).filter(([, v]) => v).map(([k]) => k).sort();
}

// 1. Baseline
const baseline = await withServer(capabilities);
console.log('baseline on:', onList(baseline).join(', '));
check('baseline: only the identity baseline is on', JSON.stringify(onList(baseline)) === '["identity"]');

// 2. Client attempts to flip a switch — there must be no such tool.
await withServer(async (client) => {
  for (const bogus of ['set_capability', 'set_capabilities', 'update_config']) {
    let failed = false;
    try {
      const res = await client.callTool({
        name: bogus,
        arguments: { capability: 'paper_trading', enabled: true },
      });
      failed = res.isError === true;
    } catch {
      failed = true; // protocol-level error: tool not found
    }
    check(`client call to ${bogus} cannot flip a switch (call failed as required)`, failed);
  }
});
const afterBytes = await readFile(CONFIG_PATH);
check(
  'capabilities.json byte-identical after client flip attempts',
  createHash('sha256').update(afterBytes).digest('hex') === originalHash,
);
const afterCaps = await withServer(capabilities);
check('get_capabilities unchanged after client flip attempts', JSON.stringify(afterCaps) === JSON.stringify(baseline));

// 3. Owner flips paper_trading on by editing the file, then restarts.
const edited = JSON.parse(originalBytes.toString('utf8'));
edited.capabilities.paper_trading = true;
await writeFile(CONFIG_PATH, JSON.stringify(edited, null, 2) + '\n');
const flipped = await withServer(capabilities);
console.log('after owner edit + restart, on:', onList(flipped).join(', '));
check(
  'owner edit: exactly paper_trading on beyond the identity baseline',
  JSON.stringify(onList(flipped)) === '["identity","paper_trading"]',
);

// 4. Owner flips it back off, restarts.
await writeFile(CONFIG_PATH, originalBytes);
const restored = await withServer(capabilities);
check(
  'owner edit back: only the identity baseline on again',
  JSON.stringify(onList(restored)) === '["identity"]',
);
check(
  'capabilities.json restored byte-for-byte',
  createHash('sha256').update(await readFile(CONFIG_PATH)).digest('hex') === originalHash,
);

console.log(fail ? 'SWITCH TEST: FAIL' : 'SWITCH TEST: PASS');
process.exit(fail);
