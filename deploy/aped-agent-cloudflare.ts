// ApEd ape runtime — hosted port (stage 1, step 5: public hosting).
//
// A stateless, read-only MCP endpoint for the whole ApEd cast, ported
// line-for-line from ../server.js + ../lib/*.js. The token served comes
// from the request path: /mcp/<tokenId> serves that ape, bare /mcp keeps
// serving ape #6 (the original launch token). Same five tools, same
// output shapes, same hard limits: no write tools, no signing, no keys —
// every chain access is an eth_call / eth_getBalance read against
// ApEdApes v3 (0x8baf3fe97cbffa5c4055b77a71de4194c55a8121, Base 8453).
// (The filename keeps its launch-era name; the handler is multi-token.)
//
// Selectors are hardcoded (computed with the runtime's own lib/keccak.js)
// because Deno has no keccak-256 in WebCrypto. Capability switches mirror
// ../capabilities.json verbatim: identity on, everything else off; the
// owner changes them by editing this val and the local config together.

const DEFAULT_TOKEN_ID = 6;
const MAX_TOKEN_ID = 444;
const CONTRACT = "0x8baf3fe97cbffa5c4055b77a71de4194c55a8121";
const CHAIN_ID = 8453;
const RPC_URLS = ["https://mainnet.base.org", "https://base.drpc.org"];
const REGISTRY_6551 = "0x000000006551c19487814612e58FE06813775758";
const IMPL_6551 = "0x9d8Ee22f8E09965cb97faF6AeAB11b8B4098D5Ec";
const BASE_ADDRESS_KEY = "address[0x0001000002210500]";
const ENDPOINT_KEYS = ["endpoint[mcp]", "endpoint[a2a]", "endpoint[web]", "endpoint[x402]"];
const STABLES = [
  { symbol: "USDC", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" },
  { symbol: "USDT", address: "0xfde4C96c8593536E31F229EA8f37b2ADa2699bb2" },
];
const CAPABILITIES = {
  capabilities: {
    external_mcp_shelf: false,
    general_tools: false,
    identity: true,
    paper_trading: false,
    trading: false,
  },
  note: "Owner-switch config for the ApEd ape runtime. The owner edits this file by hand and restarts the runtime; NO MCP tool can change it. Every capability is off by default except the read-only identity baseline. Capabilities beyond identity have no implementation at stage 1 — a switch set to true only changes what get_capabilities reports until the capability is actually built and owner-enabled in a later stage.",
  version: 1,
};

// --- tiny ABI codec (ported from lib/chain.js, Buffer -> Uint8Array) ------

const SEL = {
  ownerOf: "6352211e",
  tokenAccount: "50dfc5b1",
  agentIdOf: "540a90d0",
  agentRegistry: "0d1cfcae",
  agentBaseURI: "3762a0c3",
  metadata: "df670be1",
  registryAccount: "246a0021",
  balanceOf: "70a08231",
  decimals: "313ce567",
};

function encodeAddress(addr: string): string {
  const clean = addr.toLowerCase().replace(/^0x/, "");
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error(`invalid address: ${addr}`);
  return clean.padStart(64, "0");
}
function encodeUint(value: bigint | number): string {
  const v = BigInt(value);
  if (v < 0n) throw new Error("cannot ABI-encode a negative uint");
  return v.toString(16).padStart(64, "0");
}
function decodeAddress(hex: string): string {
  return "0x" + hex.replace(/^0x/, "").slice(-40).toLowerCase();
}
function decodeUint(hex: string): bigint {
  return BigInt(hex);
}
function encodeString(str: string): string {
  const bytes = new TextEncoder().encode(str);
  const padded = new Uint8Array(Math.ceil(bytes.length / 32) * 32);
  padded.set(bytes);
  return encodeUint(bytes.length) + bytesToHex(padded);
}
function bytesToHex(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}
function hexToBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/, "");
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  return out;
}
/** Decode an ABI dynamic `bytes` return value (offset word, length word, data). */
function decodeBytes(hex: string): Uint8Array {
  const clean = hex.replace(/^0x/, "");
  if (clean.length < 128) return new Uint8Array(0);
  const length = Number(BigInt("0x" + clean.slice(64, 128)));
  return hexToBytes(clean.slice(128, 128 + length * 2));
}
function decodeString(hex: string): string {
  return new TextDecoder().decode(decodeBytes(hex));
}

// --- JSON-RPC client with endpoint fallback --------------------------------

let rpcId = 0;
async function rpcCall(method: string, params: unknown[]): Promise<string> {
  let lastErr: Error | null = null;
  for (const url of RPC_URLS) {
    try {
      const res = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method, params }),
      });
      if (!res.ok) throw new Error(`RPC HTTP ${res.status} for ${method}`);
      const body = await res.json();
      if (body.error) throw new Error(`RPC error for ${method}: ${JSON.stringify(body.error)}`);
      return body.result;
    } catch (err) {
      lastErr = err as Error;
    }
  }
  throw lastErr ?? new Error(`RPC failed for ${method}`);
}
function ethCall(to: string, data: string): Promise<string> {
  return rpcCall("eth_call", [{ to, data: "0x" + data }, "latest"]);
}

// --- identity loader (ported from lib/identity.js) --------------------------

function erc7930Address(chainId: number, account: string): string {
  let chainHex = BigInt(chainId).toString(16);
  if (chainHex.length % 2) chainHex = "0" + chainHex;
  return "0x00010000" + chainHex + "14" + account.toLowerCase().replace(/^0x/, "");
}
function agentRegistrationKey(registry: string, agentId: bigint): string {
  return `agent-registration[${erc7930Address(CHAIN_ID, registry)}][${agentId}]`;
}

interface Identity {
  tokenId: number;
  contract: string;
  chainId: number;
  owner: string;
  wallet: string;
  walletCrossCheck: { source: string; address: string; matchesContract: boolean };
  agentId: number | string | null;
  agentRegistry: string;
  agentRegistryAddress: string;
  agentURI: string | null;
  profile: Record<string, string>;
  unsetProfileKeys: string[];
}

async function loadIdentity(tokenId: number): Promise<Identity> {
  const [owner, wallet, agentIdRaw, registry, agentBaseURI] = await Promise.all([
    ethCall(CONTRACT, SEL.ownerOf + encodeUint(tokenId)).then(decodeAddress),
    ethCall(CONTRACT, SEL.tokenAccount + encodeUint(tokenId)).then(decodeAddress),
    ethCall(CONTRACT, SEL.agentIdOf + encodeUint(tokenId)).then(decodeUint),
    ethCall(CONTRACT, SEL.agentRegistry).then(decodeAddress),
    ethCall(CONTRACT, SEL.agentBaseURI).then(decodeString),
  ]);
  const registryDerivedWallet = await ethCall(
    REGISTRY_6551,
    SEL.registryAccount +
      encodeAddress(IMPL_6551) +
      encodeUint(0) +
      encodeUint(CHAIN_ID) +
      encodeAddress(CONTRACT) +
      encodeUint(tokenId),
  ).then(decodeAddress);

  const profileKeys = [BASE_ADDRESS_KEY];
  if (agentIdRaw > 0n) profileKeys.push(agentRegistrationKey(registry, agentIdRaw));
  profileKeys.push("context", ...ENDPOINT_KEYS);

  const profile: Record<string, string> = {};
  const unsetProfileKeys: string[] = [];
  for (const key of profileKeys) {
    const raw = decodeBytes(
      await ethCall(CONTRACT, SEL.metadata + encodeUint(tokenId) + encodeUint(64) + encodeString(key)),
    );
    if (raw.length === 0) {
      unsetProfileKeys.push(key);
    } else if (key === BASE_ADDRESS_KEY) {
      profile[key] = "0x" + bytesToHex(raw);
    } else {
      profile[key] = new TextDecoder().decode(raw);
    }
  }

  return {
    tokenId,
    contract: CONTRACT,
    chainId: CHAIN_ID,
    owner,
    wallet,
    walletCrossCheck: {
      source: "ERC-6551 registry account()",
      address: registryDerivedWallet,
      matchesContract: registryDerivedWallet.toLowerCase() === wallet.toLowerCase(),
    },
    agentId: agentIdRaw > 0n ? (agentIdRaw <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(agentIdRaw) : agentIdRaw.toString()) : null,
    agentRegistry: `eip155:${CHAIN_ID}:${registry}`,
    agentRegistryAddress: registry,
    agentURI: agentBaseURI ? `${agentBaseURI}${tokenId}` : null,
    profile,
    unsetProfileKeys,
  };
}

// --- tools (ported from server.js) ------------------------------------------

function textResult(obj: unknown) {
  return { content: [{ type: "text", text: JSON.stringify(obj, null, 2) }] };
}
function errorResult(message: string) {
  return { isError: true, content: [{ type: "text", text: message }] };
}
function identityGate(): boolean {
  return CAPABILITIES.capabilities.identity === true;
}

async function buildAgentFileFallback(identity: Identity) {
  const doc: Record<string, unknown> = {
    type: "https://eips.ethereum.org/EIPS/eip-8004#registration-v1",
    wallet: identity.wallet,
    source: "built from live chain reads (agent URI fetch failed)",
  };
  if (identity.agentId !== null) {
    doc.registrations = [{ agentId: identity.agentId, agentRegistry: identity.agentRegistry }];
  }
  const endpoints = [];
  for (const key of ENDPOINT_KEYS) {
    if (identity.profile[key]) {
      endpoints.push({ name: key.slice("endpoint[".length, -1), endpoint: identity.profile[key] });
    }
  }
  if (endpoints.length > 0) doc.endpoints = endpoints;
  if (identity.profile.context) doc.context = identity.profile.context;
  return doc;
}

const TOOLS = [
  {
    name: "get_identity",
    title: "Get token identity",
    description:
      "Read the loaded token's on-chain identity from ApEdApes v3: owner, ERC-6551 wallet, ERC-8004 agentId and registry, agent URI. Read-only chain reads.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_profile",
    title: "Get token profile",
    description:
      "Read the loaded token's ERC-721T on-chain profile: every key that is set, with its value. Unset keys are listed as unset, never invented.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_agent_file",
    title: "Get agent registration file",
    description:
      "Return the token's ERC-8004 registration document as served at its agent URI. If the URI cannot be fetched, the document is rebuilt from live chain reads and marked as such.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_wallet_balances",
    title: "Get wallet balances",
    description:
      "Read-only balances of the loaded token's ERC-6551 wallet: native ETH and the well-known Base stables (USDC, USDT), read live from chain.",
    inputSchema: { type: "object", properties: {} },
  },
  {
    name: "get_capabilities",
    title: "Get capability switches",
    description:
      "Report the owner-switch config (capabilities.json) verbatim: which capabilities the owner has switched on or off. This tool only reports — no tool in this runtime can change a switch.",
    inputSchema: { type: "object", properties: {} },
  },
];

async function callTool(name: string, tokenId: number) {
  try {
    switch (name) {
      case "get_identity": {
        if (!identityGate()) return errorResult("identity capability is switched off in the owner config");
        return textResult(await loadIdentity(tokenId));
      }
      case "get_profile": {
        if (!identityGate()) return errorResult("identity capability is switched off in the owner config");
        const identity = await loadIdentity(tokenId);
        return textResult({
          tokenId: identity.tokenId,
          profile: identity.profile,
          unsetProfileKeys: identity.unsetProfileKeys,
        });
      }
      case "get_agent_file": {
        if (!identityGate()) return errorResult("identity capability is switched off in the owner config");
        const identity = await loadIdentity(tokenId);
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
      }
      case "get_wallet_balances": {
        if (!identityGate()) return errorResult("identity capability is switched off in the owner config");
        const identity = await loadIdentity(tokenId);
        const ethWei = BigInt(await rpcCall("eth_getBalance", [identity.wallet, "latest"]));
        const stables = [];
        for (const stable of STABLES) {
          const [raw, decimals] = await Promise.all([
            ethCall(stable.address, SEL.balanceOf + encodeAddress(identity.wallet)).then(decodeUint),
            ethCall(stable.address, SEL.decimals).then((h) => Number(decodeUint(h))),
          ]);
          const whole = raw / 10n ** BigInt(decimals);
          const frac = (raw % 10n ** BigInt(decimals)).toString().padStart(decimals, "0").replace(/0+$/, "");
          stables.push({
            symbol: stable.symbol,
            token: stable.address,
            balance: frac ? `${whole}.${frac}` : `${whole}`,
            raw: raw.toString(),
            decimals,
          });
        }
        const ethWhole = ethWei / 10n ** 18n;
        const ethFrac = (ethWei % 10n ** 18n).toString().padStart(18, "0").replace(/0+$/, "");
        return textResult({
          tokenId: identity.tokenId,
          wallet: identity.wallet,
          eth: { balance: ethFrac ? `${ethWhole}.${ethFrac}` : `${ethWhole}`, wei: ethWei.toString() },
          stables,
        });
      }
      case "get_capabilities": {
        return textResult({
          tokenId,
          ...CAPABILITIES,
          switchChanges: "owner-only: edit capabilities.json by hand and restart the runtime",
        });
      }
      default:
        return errorResult(`unknown tool: ${name}`);
    }
  } catch (err) {
    return errorResult(`chain read failed: ${(err as Error).message || err}`);
  }
}

// --- stateless streamable-HTTP MCP face --------------------------------------

function jsonRpcResult(id: unknown, result: unknown): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, result }), {
    headers: { "content-type": "application/json" },
  });
}
function jsonRpcError(id: unknown, code: number, message: string): Response {
  return new Response(JSON.stringify({ jsonrpc: "2.0", id, error: { code, message } }), {
    status: 400,
    headers: { "content-type": "application/json" },
  });
}

// --- per-token routing -------------------------------------------------------
// /mcp/<tokenId> serves that ape; bare /mcp (or any path without an /mcp/<id>
// tail, e.g. a platform root) serves the default launch token, #6.

type TokenRoute = { tokenId: number } | { error: string };

function resolveToken(req: Request): TokenRoute {
  let pathname: string;
  try {
    pathname = new URL(req.url).pathname.replace(/\/+$/, "");
  } catch {
    return { tokenId: DEFAULT_TOKEN_ID };
  }
  const match = pathname.match(/\/mcp(?:\/([^/]+))?$/);
  if (!match || match[1] === undefined) return { tokenId: DEFAULT_TOKEN_ID };
  const seg = match[1];
  if (!/^\d+$/.test(seg)) {
    return { error: `invalid token id "${seg}": token ids are integers from 1 to ${MAX_TOKEN_ID}` };
  }
  const tokenId = Number(seg);
  if (tokenId < 1 || tokenId > MAX_TOKEN_ID) {
    return { error: `token id ${tokenId} is out of range: the ApEd cast runs from 1 to ${MAX_TOKEN_ID}` };
  }
  return { tokenId };
}

/** ownerOf, or null when the call reverts — i.e. the token is not minted. */
async function ownerOfOrNull(tokenId: number): Promise<string | null> {
  try {
    return decodeAddress(await ethCall(CONTRACT, SEL.ownerOf + encodeUint(tokenId)));
  } catch (err) {
    if (/revert/i.test((err as Error).message || "")) return null;
    throw err;
  }
}

async function handler(req: Request): Promise<Response> {
  const route = resolveToken(req);

  if (req.method === "GET") {
    if ("error" in route) return jsonRpcError(null, -32602, route.error);
    return new Response(
      JSON.stringify({
        name: "aped-agent-runtime",
        version: "0.1.0",
        serves: `ApEd ape #${route.tokenId} on ApEdApes v3, Base mainnet — every ape answers at /mcp/<tokenId>; bare /mcp serves #${DEFAULT_TOKEN_ID}`,
        transport: "stateless MCP over HTTP — POST JSON-RPC to this URL",
        tools: TOOLS.map((t) => t.name),
      }),
      { headers: { "content-type": "application/json" } },
    );
  }
  if (req.method !== "POST") return new Response("method not allowed", { status: 405 });

  let body: { jsonrpc?: string; id?: unknown; method?: string; params?: Record<string, unknown> };
  try {
    body = await req.json();
  } catch {
    return jsonRpcError(null, -32700, "parse error");
  }
  const { id, method, params } = body;

  if (method && method.startsWith("notifications/")) return new Response(null, { status: 202 });

  if ("error" in route) return jsonRpcError(id ?? null, -32602, route.error);
  const tokenId = route.tokenId;

  switch (method) {
    case "initialize":
      return jsonRpcResult(id, {
        protocolVersion: (params?.protocolVersion as string) || "2025-03-26",
        capabilities: { tools: { listChanged: true } },
        serverInfo: { name: "aped-agent-runtime", version: "0.1.0" },
      });
    case "ping":
      return jsonRpcResult(id, {});
    case "tools/list":
      return jsonRpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = (params?.name as string) || "";
      let owner: string | null;
      try {
        owner = await ownerOfOrNull(tokenId);
      } catch (err) {
        return jsonRpcError(id ?? null, -32603, `chain read failed: ${(err as Error).message || err}`);
      }
      if (owner === null) {
        return jsonRpcError(id ?? null, -32000, `ApEd ape #${tokenId} is not minted yet — its endpoint opens the day it mints`);
      }
      return jsonRpcResult(id, await callTool(name, tokenId));
    }
    default:
      return jsonRpcError(id ?? null, -32601, `method not found: ${method}`);
  }
}

export default { fetch: handler };
