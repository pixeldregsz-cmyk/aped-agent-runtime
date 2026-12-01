// Step-4 milestone test (plan test (d)): a real MCP client over HTTP.
//   - starts the runtime as a separate process: node server.js --http
//   - connects an MCP SDK client to http://localhost:<port>/mcp
//     (streamable HTTP transport, session initialize)
//   - lists tools and calls every one
//   - verifies the identity answers against INDEPENDENT chain reads made
//     here with curl (no shared code with the runtime's loader)
//   - verifies profile/balances answers against the curl-verified step-1
//     output and a fresh curl eth_getBalance of the token's wallet
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const execFileP = promisify(execFile);
const RUNTIME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const TOKEN_ID = Number(process.env.APED_TOKEN_ID || 367);
const PORT = Number(process.env.PORT || 8377);
const RPC = process.env.BASE_RPC_URL || 'https://mainnet.base.org';
const CONTRACT = '0x8baf3fe97cbffa5c4055b77a71de4194c55a8121';
const URL_MCP = `http://localhost:${PORT}/mcp`;

let fail = 0;
const check = (label, ok, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'}: ${label}${detail ? ` — ${detail}` : ''}`);
  if (!ok) fail = 1;
};

// --- independent reads via curl -------------------------------------------
async function curlRpc(method, params) {
  const { stdout } = await execFileP('curl', [
    '-s', '-X', 'POST', RPC, '-H', 'content-type: application/json',
    '-d', JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  ]);
  const j = JSON.parse(stdout);
  if (j.error) throw new Error(`curl RPC error: ${JSON.stringify(j.error)}`);
  return j.result;
}
async function curlEthCall(data) {
  return curlRpc('eth_call', [{ to: CONTRACT, data }, 'latest']);
}
// Selectors (well-known / computed once, hardcoded here so this test
// shares no code with the runtime): ownerOf=0x6352211e,
// agentIdOf and tokenAccount computed from the keccak in test only.
const { functionSelector } = await import('../lib/keccak.js');
const arg = BigInt(TOKEN_ID).toString(16).padStart(64, '0');
const [ownerRaw, agentRaw, acctRaw] = await Promise.all([
  curlEthCall('0x6352211e' + arg),
  curlEthCall(functionSelector('agentIdOf(uint256)') + arg),
  curlEthCall(functionSelector('tokenAccount(uint256)') + arg),
]);
const curlIdentity = {
  owner: '0x' + ownerRaw.slice(-40),
  agentId: Number(BigInt(agentRaw)),
  wallet: '0x' + acctRaw.slice(-40),
};
console.log('independent curl reads:', JSON.stringify(curlIdentity));
const curlEthWei = BigInt(await curlRpc('eth_getBalance', [curlIdentity.wallet, 'latest']));
console.log('independent curl eth_getBalance(wallet):', curlEthWei.toString(), 'wei');

const step1 = JSON.parse(
  await readFile(path.join(RUNTIME_DIR, 'test-output', `step1-token${TOKEN_ID}.json`), 'utf8'),
);

// --- start the HTTP server process ----------------------------------------
const serverProc = spawn('node', [path.join(RUNTIME_DIR, 'server.js'), '--http'], {
  env: { ...process.env, APED_TOKEN_ID: String(TOKEN_ID), PORT: String(PORT) },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
serverProc.stderr.on('data', (d) => { serverLog += d; });
try {
  // Wait until the port answers (404 on / is the server's own response).
  let up = false;
  for (let i = 0; i < 50 && !up; i++) {
    try {
      const res = await fetch(`http://localhost:${PORT}/`);
      up = res.status === 404;
    } catch {
      await new Promise((r) => setTimeout(r, 200));
    }
  }
  check('HTTP server process up', up, serverLog.trim().split('\n').pop() || '');
  if (!up) throw new Error('server did not come up');

  // --- real MCP client over HTTP ------------------------------------------
  const transport = new StreamableHTTPClientTransport(new URL(URL_MCP));
  const client = new Client({ name: 'aped-http-e2e', version: '0.1.0' });
  await client.connect(transport);
  console.log(`MCP client connected over HTTP: server=${client.getServerVersion()?.name} url=${URL_MCP}`);

  const { tools } = await client.listTools();
  const names = tools.map((t) => t.name).sort();
  console.log('tools/list:', names.join(', '));
  check(
    'tool set is exactly the five read-only tools',
    JSON.stringify(names) ===
      JSON.stringify(['get_agent_file', 'get_capabilities', 'get_identity', 'get_profile', 'get_wallet_balances']),
  );

  const call = async (name) => {
    const res = await client.callTool({ name, arguments: {} });
    if (res.isError) throw new Error(`${name} returned error: ${res.content?.[0]?.text}`);
    return JSON.parse(res.content[0].text);
  };

  const identity = await call('get_identity');
  console.log('--- get_identity (over HTTP) ---');
  console.log(JSON.stringify(identity, null, 2));
  check('HTTP get_identity.owner matches curl ownerOf', identity.owner === curlIdentity.owner, identity.owner);
  check('HTTP get_identity.agentId matches curl agentIdOf', identity.agentId === curlIdentity.agentId, String(identity.agentId));
  check('HTTP get_identity.wallet matches curl tokenAccount', identity.wallet === curlIdentity.wallet, identity.wallet);
  check(
    'HTTP get_identity.profile matches curl-verified step-1 profile',
    JSON.stringify(identity.profile) === JSON.stringify(step1.profile),
  );
  check(
    'HTTP get_identity.unsetProfileKeys: context + all endpoints unset',
    JSON.stringify(identity.unsetProfileKeys) ===
      JSON.stringify(['context', 'endpoint[mcp]', 'endpoint[a2a]', 'endpoint[web]', 'endpoint[x402]']),
  );

  const profile = await call('get_profile');
  check('HTTP get_profile matches step-1 profile', JSON.stringify(profile.profile) === JSON.stringify(step1.profile));

  const agentFile = await call('get_agent_file');
  console.log('--- get_agent_file (over HTTP) ---');
  console.log(JSON.stringify(agentFile, null, 2));
  check(
    'HTTP get_agent_file is the registration document for this token',
    agentFile.type === 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1' &&
      typeof agentFile.name === 'string' && agentFile.name.includes(`#${TOKEN_ID}`),
    agentFile.name || '(no name)',
  );

  const balances = await call('get_wallet_balances');
  console.log('--- get_wallet_balances (over HTTP) ---');
  console.log(JSON.stringify(balances, null, 2));
  check('HTTP balances wallet matches curl tokenAccount', balances.wallet === curlIdentity.wallet);
  check('HTTP balances ETH wei matches curl eth_getBalance', balances.eth.wei === curlEthWei.toString(), balances.eth.wei);

  const caps = await call('get_capabilities');
  console.log('--- get_capabilities (over HTTP) ---');
  console.log(JSON.stringify(caps, null, 2));
  const on = Object.entries(caps.capabilities).filter(([, v]) => v).map(([k]) => k);
  check('HTTP get_capabilities: only the identity baseline on', JSON.stringify(on) === '["identity"]', on.join(', '));

  await client.close();
} finally {
  serverProc.kill('SIGTERM');
  await new Promise((r) => setTimeout(r, 300));
}

console.log(fail ? 'HTTP END-TO-END TEST: FAIL' : 'HTTP END-TO-END TEST: PASS');
process.exit(fail);
