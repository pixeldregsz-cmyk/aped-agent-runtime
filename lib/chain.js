// Minimal JSON-RPC client and ABI codec for exactly the reads the metadata
// service needs. No dependencies — uses the global fetch (Node >= 18).
//
// Reads performed:
//   - ERC-6551 registry account(implementation, chainId, tokenContract, tokenId, salt)
//   - ApEdApes agentIdOf(tokenId)            (0 = not registered)
//   - ApEdApes agentRegistry()               (the ERC-8004 registry it names)
//   - ApEdApes metadata(tokenId, key)        (the ERC-8048 / ERC-721T store)
//   - ERC-20 balanceOf(address), decimals()
//   - eth_getBalance (native ETH)

import { functionSelector } from './keccak.js';

export const ERC6551_REGISTRY = '0x000000006551c19487814612e58FE06813775758';
export const ERC6551_IMPLEMENTATION = '0x9d8Ee22f8E09965cb97faF6AeAB11b8B4098D5Ec';

function encodeAddress(addr) {
  const clean = addr.toLowerCase().replace(/^0x/, '');
  if (!/^[0-9a-f]{40}$/.test(clean)) throw new Error(`invalid address: ${addr}`);
  return clean.padStart(64, '0');
}

function encodeUint(value) {
  const v = BigInt(value);
  if (v < 0n) throw new Error('cannot ABI-encode a negative uint');
  return v.toString(16).padStart(64, '0');
}

function decodeAddress(hex) {
  const clean = hex.replace(/^0x/, '');
  return '0x' + clean.slice(-40).toLowerCase();
}

function decodeUint(hex) {
  return BigInt(hex);
}

function encodeString(str) {
  const bytes = Buffer.from(str, 'utf8');
  const padded = Buffer.alloc(Math.ceil(bytes.length / 32) * 32);
  bytes.copy(padded);
  return encodeUint(bytes.length) + padded.toString('hex');
}

/** Decode an ABI dynamic `bytes` return value (offset word, length word, data). */
function decodeBytes(hex) {
  const clean = hex.replace(/^0x/, '');
  if (clean.length < 128) return Buffer.alloc(0);
  const length = Number(BigInt('0x' + clean.slice(64, 128)));
  return Buffer.from(clean.slice(128, 128 + length * 2), 'hex');
}

export class RpcClient {
  constructor(url) {
    this.url = url;
    this._id = 0;
  }

  async call(method, params) {
    const res = await fetch(this.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++this._id, method, params }),
    });
    if (!res.ok) throw new Error(`RPC HTTP ${res.status} for ${method}`);
    const body = await res.json();
    if (body.error) throw new Error(`RPC error for ${method}: ${JSON.stringify(body.error)}`);
    return body.result;
  }

  async ethCall(to, data) {
    return this.call('eth_call', [{ to, data }, 'latest']);
  }

  async getBalanceWei(address) {
    const hex = await this.call('eth_getBalance', [address, 'latest']);
    return BigInt(hex);
  }

  /**
   * The ERC-6551 token-bound account address for a token, per the canonical
   * registry. CORRECTED in this runtime copy: the canonical registry
   * signature is account(address,bytes32,uint256,address,uint256) —
   * (implementation, salt, chainId, tokenContract, tokenId), the exact
   * convention ApEdApes.tokenAccount() uses on-chain (TBA_SALT = 0). The
   * metadata-service original encoded a different argument arrangement
   * whose selector the live registry does not implement (it reverts).
   */
  async tokenBoundAccount({ tokenContract, tokenId, chainId }) {
    const data =
      functionSelector('account(address,bytes32,uint256,address,uint256)') +
      encodeAddress(ERC6551_IMPLEMENTATION) +
      encodeUint(0) + // salt (bytes32 encoding of TBA_SALT = 0)
      encodeUint(chainId) +
      encodeAddress(tokenContract) +
      encodeUint(tokenId);
    return decodeAddress(await this.ethCall(ERC6551_REGISTRY, data));
  }

  /** The ERC-8004 agentId the contract recorded for a token (0n = not registered). */
  async agentIdOf(contractAddress, tokenId) {
    const data = functionSelector('agentIdOf(uint256)') + encodeUint(tokenId);
    return decodeUint(await this.ethCall(contractAddress, data));
  }

  /** The ERC-8004 Identity Registry address the contract is configured against. */
  async agentRegistry(contractAddress) {
    const data = functionSelector('agentRegistry()');
    return decodeAddress(await this.ethCall(contractAddress, data));
  }

  /**
   * One value from the contract's ERC-8048 onchain metadata store — the
   * token's ERC-721T profile (context, endpoint[<type>], ...). Returns the
   * raw bytes; an unset key reads back as an empty buffer.
   */
  async tokenMetadata(contractAddress, tokenId, key) {
    const data =
      functionSelector('metadata(uint256,string)') +
      encodeUint(tokenId) +
      encodeUint(64) + // offset of the string argument
      encodeString(key);
    return decodeBytes(await this.ethCall(contractAddress, data));
  }

  // --- ApEd runtime additions (stage 1) ---------------------------------
  // The reads below are NOT in the metadata-service copy; the loader needs
  // them and they follow the same raw-eth_call pattern.

  /** The token's current owner (ERC-721 ownerOf). */
  async ownerOf(contractAddress, tokenId) {
    const data = functionSelector('ownerOf(uint256)') + encodeUint(tokenId);
    return decodeAddress(await this.ethCall(contractAddress, data));
  }

  /** The token's ERC-6551 account as the NFT contract itself computes it. */
  async tokenAccountOf(contractAddress, tokenId) {
    const data = functionSelector('tokenAccount(uint256)') + encodeUint(tokenId);
    return decodeAddress(await this.ethCall(contractAddress, data));
  }

  /** The contract's agent base URI (string); agentURI = this + tokenId. */
  async agentBaseURI(contractAddress) {
    const data = functionSelector('agentBaseURI()');
    const hex = (await this.ethCall(contractAddress, data)).replace(/^0x/, '');
    if (hex.length < 128) return '';
    const length = Number(BigInt('0x' + hex.slice(64, 128)));
    return Buffer.from(hex.slice(128, 128 + length * 2), 'hex').toString('utf8');
  }

  async erc20BalanceOf(tokenAddress, account) {
    const data = functionSelector('balanceOf(address)') + encodeAddress(account);
    return decodeUint(await this.ethCall(tokenAddress, data));
  }

  async erc20Decimals(tokenAddress) {
    const data = functionSelector('decimals()');
    return Number(decodeUint(await this.ethCall(tokenAddress, data)));
  }
}
