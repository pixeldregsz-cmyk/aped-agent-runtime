// ApEd ape runtime — MCP server (stage 1, steps 2–4).
//
// Serves ONE token's read-only identity/context tools over MCP:
//   get_identity        on-chain identity (owner, 6551 wallet, agentId,
//                       registry, agentURI) from the step-1 loader
//   get_profile         the token's set ERC-721T profile keys (unset omitted)
//   get_agent_file      the ERC-8004 registration document at the agent URI
//   get_wallet_balances the 6551 wallet's ETH + Base stable balances (reads)
//   get_capabilities    the owner-switch config state, verbatim
//
// HARD LIMITS (by construction, not by policy):
//   - No write tools. No tool flips a capability switch — switches live
//     in capabilities.json, which only the owner edits by hand.
//   - No signing, no keys, no transaction code anywhere in this process.
//   - Every chain access is an eth_call / eth_getBalance read.
//
// Transports: --stdio (step 2) or --http (step 4, streamable HTTP on
// http://localhost:<port>/mcp). Token + endpoints come from
// runtime.config.json, overridable by env (APED_TOKEN_ID, BASE_RPC_URL,
// APED_CONTRACT_ADDRESS, PORT).

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer as createHttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { isInitializeRequest } from '@modelcontextprotocol/sdk/types.js';
import { loadIdentity, APED_V3, DEFAULT_RPC_URL, BASE_CHAIN_ID, ENDPOINT_KEYS } from './lib/identity.js';
import { RpcClient } from './lib/chain.js';
import { loadCapabilities, capabilityEnabled } from './lib/capabilities.js';

const RUNTIME_DIR = path.dirname(fileURLToPath(import.meta.url));

async function loadRuntimeConfig() {
  let file = {};
  try {
    file = JSON.parse(await readFile(path.join(RUNTIME_DIR, 'runtime.config.json'), 'utf8'));
  } catch {
    /* defaults below apply */
  }
  return {
    tokenId: Number(process.env.APED_TOKEN_ID || file.tokenId || 367),
    contractAddress: process.env.APED_CONTRACT_ADDRESS || file.contractAddress || APED_V3,
    rpcUrl: process.env.BASE_RPC_URL || file.rpcUrl || DEFAULT_RPC_URL,
    chainId: Number(file.chainId || BASE_CHAIN_ID),
    httpPort: Number(process.env.PORT || file.httpPort || 8377),
  };
}

const config = await loadRuntimeConfig();
const loaderOpts = {
  contractAddress: config.contractAddress,
  rpcUrl: config.rpcUrl,
  chainId: config.chainId,
};

// Well-known Base mainnet stables, balances read live (decimals on-chain).
const STABLES = [
  { symbol: 'USDC', address: '0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913' },
  { symbol: 'USDT', address: '0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2' },
];

function textResult(obj) {
  return { content: [{ type: 'text', text: JSON.stringify(obj, null, 2) }] };
}

function errorResult(message) {
  return { isError: true, content: [{ type: 'text', text: message }] };
}

/** Identity-baseline gate: the read tools answer only while the owner
 *  leaves the `identity` switch on in capabilities.json. */
async function identityGate() {
  return capabilityEnabled('identity');
}

async function buildAgentFileFallback(identity) {
  // Mirrors the metadata service's agent-document construction from live
  // chain reads, used only when the served agent URI cannot be fetched.
  const doc = {
    type: 'https://eips.ethereum.org/EIPS/eip-8004#registration-v1',
    wallet: identity.wallet,
    source: 'built from live chain reads (agent URI fetch failed)',
  };
  if (identity.agentId !== null) {
    doc.registrations = [{ agentId: identity.agentId, agentRegistry: identity.agentRegistry }];
  }
  const endpoints = [];
  for (const key of ENDPOINT_KEYS) {
    if (identity.profile[key]) {
      endpoints.push({ name: key.slice('endpoint['.length, -1), endpoint: identity.profile[key] });
    }
  }
  if (endpoints.length > 0) doc.endpoints = endpoints;
  if (identity.profile.context) doc.context = identity.profile.context;
  return doc;
}

function createMcpServer() {
  const server = new McpServer({ name: 'aped-agent-runtime', version: '0.1.0' });

  server.registerTool(
    'get_identity',
    {
      title: 'Get token identity',
      description:
        "Read the loaded token's on-chain identity from ApEdApes v3: owner, ERC-6551 wallet, ERC-8004 agentId and registry, agent URI. Read-only chain reads.",
      inputSchema: {},
    },
    async () => {
      if (!(await identityGate())) return errorResult('identity capability is switched off in the owner config');
      try {
        return textResult(await loadIdentity(config.tokenId, loaderOpts));
      } catch (err) {
        return errorResult(`chain read failed: ${err.message || err}`);
      }
    },
  );

  server.registerTool(
    'get_profile',
    {
      title: 'Get token profile',
      description:
        "Read the loaded token's ERC-721T on-chain profile: every key that is set, with its value. Unset keys are listed as unset, never invented.",
      inputSchema: {},
    },
    async () => {
      if (!(await identityGate())) return errorResult('identity capability is switched off in the owner config');
      try {
        const identity = await loadIdentity(config.tokenId, loaderOpts);
        return textResult({
          tokenId: identity.tokenId,
          profile: identity.profile,
          unsetProfileKeys: identity.unsetProfileKeys,
        });
      } catch (err) {
        return errorResult(`chain read failed: ${err.message || err}`);
      }
    },
  );

  server.registerTool(
    'get_agent_file',
    {
      title: 'Get agent registration file',
      description:
        "Return the token's ERC-8004 registration document as served at its agent URI. If the URI cannot be fetched, the document is rebuilt from live chain reads and marked as such.",
      inputSchema: {},
    },
    async () => {
      if (!(await identityGate())) return errorResult('identity capability is switched off in the owner config');
      try {
        const identity = await loadIdentity(config.tokenId, loaderOpts);
        if (identity.agentURI) {
          try {
            const res = await fetch(identity.agentURI);
            if (res.ok) {
              const doc = await res.json();
              // The on-chain ERC-721T profile is canonical (the metadata
              // service's mirror rule): once a `context` is written
              // on-chain, the served file carries it, even though the
              // static file at the agent URI predates the write. While
              // the key is unset on-chain nothing is added — the file
              // never invents a context.
              if (identity.profile.context && doc.context !== identity.profile.context) {
                doc.context = identity.profile.context;
              }
              return textResult(doc);
            }
          } catch {
            /* fall through to the chain-built document */
          }
        }
        return textResult(await buildAgentFileFallback(identity));
      } catch (err) {
        return errorResult(`chain read failed: ${err.message || err}`);
      }
    },
  );

  server.registerTool(
    'get_wallet_balances',
    {
      title: 'Get wallet balances',
      description:
        "Read-only balances of the loaded token's ERC-6551 wallet: native ETH and the well-known Base stables (USDC, USDT), read live from chain.",
      inputSchema: {},
    },
    async () => {
      if (!(await identityGate())) return errorResult('identity capability is switched off in the owner config');
      try {
        const identity = await loadIdentity(config.tokenId, loaderOpts);
        const rpc = new RpcClient(config.rpcUrl);
        const ethWei = await rpc.getBalanceWei(identity.wallet);
        const stables = [];
        for (const stable of STABLES) {
          const [raw, decimals] = await Promise.all([
            rpc.erc20BalanceOf(stable.address, identity.wallet),
            rpc.erc20Decimals(stable.address),
          ]);
          const whole = raw / 10n ** BigInt(decimals);
          const frac = (raw % 10n ** BigInt(decimals)).toString().padStart(decimals, '0').replace(/0+$/, '');
          stables.push({
            symbol: stable.symbol,
            token: stable.address,
            balance: frac ? `${whole}.${frac}` : `${whole}`,
            raw: raw.toString(),
            decimals,
          });
        }
        const ethWhole = ethWei / 10n ** 18n;
        const ethFrac = (ethWei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
        return textResult({
          tokenId: identity.tokenId,
          wallet: identity.wallet,
          eth: { balance: ethFrac ? `${ethWhole}.${ethFrac}` : `${ethWhole}`, wei: ethWei.toString() },
          stables,
        });
      } catch (err) {
        return errorResult(`chain read failed: ${err.message || err}`);
      }
    },
  );

  server.registerTool(
    'get_capabilities',
    {
      title: 'Get capability switches',
      description:
        "Report the owner-switch config (capabilities.json) verbatim: which capabilities the owner has switched on or off. This tool only reports — no tool in this runtime can change a switch.",
      inputSchema: {},
    },
    async () => {
      const state = await loadCapabilities();
      return textResult({
        tokenId: config.tokenId,
        ...state,
        switchChanges: 'owner-only: edit capabilities.json by hand and restart the runtime',
      });
    },
  );

  return server;
}

// --- transports -----------------------------------------------------------

const mode = process.argv.includes('--http') ? 'http' : 'stdio';

if (mode === 'stdio') {
  const server = createMcpServer();
  await server.connect(new StdioServerTransport());
  console.error(`aped-agent-runtime: stdio serving token ${config.tokenId}`);
} else {
  const transports = {};
  const httpServer = createHttpServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (url.pathname !== '/mcp') {
      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: 'not found', detail: 'the MCP endpoint is /mcp' }));
      return;
    }
    let body;
    if (req.method === 'POST') {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32700, message: 'parse error' }, id: null }));
        return;
      }
    }
    const sessionId = req.headers['mcp-session-id'];
    let transport = sessionId ? transports[sessionId] : undefined;
    if (!transport) {
      if (req.method === 'POST' && isInitializeRequest(body)) {
        transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: () => randomUUID(),
          onsessioninitialized: (id) => {
            transports[id] = transport;
          },
        });
        transport.onclose = () => {
          if (transport.sessionId) delete transports[transport.sessionId];
        };
        await createMcpServer().connect(transport);
      } else {
        res.writeHead(400, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            jsonrpc: '2.0',
            error: { code: -32000, message: 'no session: send an initialize request first' },
            id: null,
          }),
        );
        return;
      }
    }
    await transport.handleRequest(req, res, body);
  });
  const httpHost = process.env.HOST || (process.env.PORT ? '0.0.0.0' : '127.0.0.1');
  await new Promise((resolve) => httpServer.listen(config.httpPort, httpHost, resolve));
  console.error(
    `aped-agent-runtime: http serving token ${config.tokenId} at http://localhost:${config.httpPort}/mcp`,
  );
}
