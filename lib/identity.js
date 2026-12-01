// ApEd agent runtime — identity loader (stage 1, step 1).
//
// Reads one token's on-chain identity from the live ApEdApes v3 contract
// over Base RPC, following the metadata service's lib/chain.js pattern
// (raw JSON-RPC eth_call, no heavy dependencies). READ-ONLY: this module
// contains no transaction-building, signing, or key material of any kind.
//
// Assembled identity:
//   - ownerOf(tokenId)                 the token's current owner
//   - tokenAccount(tokenId)            its ERC-6551 wallet (contract-computed)
//   - registry account() cross-check   the same wallet via the canonical
//                                      ERC-6551 registry (independent path)
//   - agentIdOf(tokenId)               its ERC-8004 agentId (0 = none)
//   - agentRegistry()                  the ERC-8004 registry the contract names
//   - agentURI                         {agentBaseURI}{tokenId}, as recorded
//   - the ERC-721T / ERC-8048 profile: the mint-written Base address key and
//     ENSIP-25 agent-registration key, plus `context` and every
//     endpoint[<type>] key. Set keys carry their values; unset keys are
//     reported in `unsetProfileKeys` — named as unset, never invented.

import { RpcClient } from './chain.js';

export const APED_V3 = '0x8baf3fe97cbffa5c4055b77a71de4194c55a8121';
export const BASE_CHAIN_ID = 8453;
export const DEFAULT_RPC_URL = 'https://mainnet.base.org';

// The contract's BASE_ADDRESS_KEY constant (ApEdApes.sol line 213).
export const BASE_ADDRESS_KEY = 'address[0x0001000002210500]';

// The ERC-721T endpoint keys, canonical lowercase types.
export const ENDPOINT_KEYS = ['endpoint[mcp]', 'endpoint[a2a]', 'endpoint[web]', 'endpoint[x402]'];

/**
 * The ERC-7930 interoperable-address hex for an account on this chain —
 * the exact construction ApEdApes._erc7930Address uses to name the
 * ERC-8004 registry inside the ENSIP-25 agent-registration key:
 * version 0x0001, chain type 0x0000 (EIP-155), chainId in minimal
 * big-endian bytes, 0x14 length byte, then the 20-byte address.
 */
export function erc7930Address(chainId, account) {
  let chainHex = BigInt(chainId).toString(16);
  if (chainHex.length % 2) chainHex = '0' + chainHex;
  const addr = account.toLowerCase().replace(/^0x/, '');
  return '0x00010000' + chainHex + '14' + addr;
}

/** The ENSIP-25 agent-registration profile key for a token, from live values. */
export function agentRegistrationKey(registry, agentId, chainId = BASE_CHAIN_ID) {
  return `agent-registration[${erc7930Address(chainId, registry)}][${agentId}]`;
}

function asId(agentId) {
  return agentId <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(agentId) : agentId.toString();
}

/**
 * Load a token's full on-chain identity.
 * @param {number} tokenId
 * @param {{contractAddress?: string, rpcUrl?: string, chainId?: number}} [opts]
 * @returns {Promise<object>} the identity document
 * @throws on any failed chain read — a partial identity is never returned.
 */
export async function loadIdentity(tokenId, opts = {}) {
  const contractAddress = opts.contractAddress || APED_V3;
  const chainId = opts.chainId || BASE_CHAIN_ID;
  const rpc = new RpcClient(opts.rpcUrl || DEFAULT_RPC_URL);

  const [owner, wallet, agentId, registry, agentBaseURI] = await Promise.all([
    rpc.ownerOf(contractAddress, tokenId),
    rpc.tokenAccountOf(contractAddress, tokenId),
    rpc.agentIdOf(contractAddress, tokenId),
    rpc.agentRegistry(contractAddress),
    rpc.agentBaseURI(contractAddress),
  ]);

  // Independent cross-check: the canonical ERC-6551 registry must derive
  // the same account the NFT contract reports.
  const registryDerivedWallet = await rpc.tokenBoundAccount({
    tokenContract: contractAddress,
    tokenId,
    chainId,
  });

  // The ERC-721T profile. The registration key only exists once the token
  // is registered (agentId > 0); it is derived from live values, never
  // assumed.
  const profileKeys = [BASE_ADDRESS_KEY];
  if (agentId > 0n) profileKeys.push(agentRegistrationKey(registry, agentId, chainId));
  profileKeys.push('context', ...ENDPOINT_KEYS);

  const profile = {};
  const unsetProfileKeys = [];
  for (const key of profileKeys) {
    const raw = await rpc.tokenMetadata(contractAddress, tokenId, key);
    if (raw.length === 0) {
      unsetProfileKeys.push(key);
    } else if (key === BASE_ADDRESS_KEY) {
      // Mint writes abi.encodePacked(account) — 20 raw bytes, not text.
      profile[key] = '0x' + raw.toString('hex');
    } else {
      profile[key] = raw.toString('utf8');
    }
  }

  return {
    tokenId,
    contract: contractAddress,
    chainId,
    owner,
    wallet,
    walletCrossCheck: {
      source: 'ERC-6551 registry account()',
      address: registryDerivedWallet,
      matchesContract: registryDerivedWallet.toLowerCase() === wallet.toLowerCase(),
    },
    agentId: agentId > 0n ? asId(agentId) : null,
    agentRegistry: `eip155:${chainId}:${registry}`,
    agentRegistryAddress: registry,
    agentURI: agentBaseURI ? `${agentBaseURI}${tokenId}` : null,
    profile,
    unsetProfileKeys,
  };
}
