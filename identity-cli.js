// Step-1 CLI: print one token's assembled on-chain identity as JSON.
// Usage: node identity-cli.js <tokenId>
// Env: APED_CONTRACT_ADDRESS, BASE_RPC_URL override the defaults.
import { loadIdentity, APED_V3, DEFAULT_RPC_URL } from './lib/identity.js';

const tokenId = Number(process.argv[2]);
if (!Number.isSafeInteger(tokenId) || tokenId < 1) {
  console.error('usage: node identity-cli.js <tokenId>');
  process.exit(2);
}

const identity = await loadIdentity(tokenId, {
  contractAddress: process.env.APED_CONTRACT_ADDRESS || APED_V3,
  rpcUrl: process.env.BASE_RPC_URL || DEFAULT_RPC_URL,
});
console.log(JSON.stringify(identity, null, 2));
