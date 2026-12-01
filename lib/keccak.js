// Pure-JS Keccak-256 (original Keccak padding, suffix 0x01 — NOT NIST SHA3).
// Node's crypto module offers sha3-256, which differs from Keccak-256 in the
// padding byte and produces wrong Ethereum function selectors, so the hash is
// implemented here directly on the Keccak-f[1600] permutation using BigInt
// 64-bit lanes. No dependencies.
//
// Verified against known vectors in test/test.js:
//   keccak256("")                       = c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470
//   selector("balanceOf(address)")      = 0x70a08231
//   selector("transfer(address,uint256)") = 0xa9059cbb

const MASK64 = (1n << 64n) - 1n;

// Round constants for Keccak-f[1600] (24 rounds).
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
];

// Rotation offsets r[x][y], flattened as r[x + 5*y].
const ROT = [
   0,  1, 62, 28, 27,
  36, 44,  6, 55, 20,
   3, 10, 43, 25, 39,
  41, 45, 15, 21,  8,
  18,  2, 61, 56, 14,
];

function rotl64(x, n) {
  if (n === 0) return x;
  const b = BigInt(n);
  return ((x << b) | (x >> (64n - b))) & MASK64;
}

function keccakF1600(state) {
  const C = new Array(5);
  const B = new Array(25);
  for (let round = 0; round < 24; round++) {
    // theta
    for (let x = 0; x < 5; x++) {
      C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    }
    for (let x = 0; x < 5; x++) {
      const d = C[(x + 4) % 5] ^ rotl64(C[(x + 1) % 5], 1);
      for (let y = 0; y < 5; y++) state[x + 5 * y] ^= d;
    }
    // rho + pi: B[y][2x+3y] = rot(A[x][y], r[x][y])
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(state[x + 5 * y], ROT[x + 5 * y]);
      }
    }
    // chi
    for (let y = 0; y < 5; y++) {
      for (let x = 0; x < 5; x++) {
        state[x + 5 * y] =
          B[x + 5 * y] ^ ((~B[((x + 1) % 5) + 5 * y] & MASK64) & B[((x + 2) % 5) + 5 * y]);
      }
    }
    // iota
    state[0] ^= RC[round];
  }
}

const RATE_BYTES = 136; // Keccak-256: rate 1088 bits, capacity 512 bits.

/** Keccak-256 of a Uint8Array or UTF-8 string. Returns a 32-byte Uint8Array. */
export function keccak256(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const state = new Array(25).fill(0n);

  // Absorb with pad10*1, Keccak domain suffix 0x01.
  const padded = new Uint8Array(bytes.length + (RATE_BYTES - (bytes.length % RATE_BYTES)));
  padded.set(bytes);
  padded[bytes.length] = 0x01;
  padded[padded.length - 1] |= 0x80;

  for (let block = 0; block < padded.length; block += RATE_BYTES) {
    for (let i = 0; i < RATE_BYTES; i++) {
      const lane = i >> 3;
      state[lane] ^= BigInt(padded[block + i]) << BigInt((i & 7) * 8);
    }
    keccakF1600(state);
  }

  // Squeeze the first 32 bytes.
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = Number((state[i >> 3] >> BigInt((i & 7) * 8)) & 0xffn);
  }
  return out;
}

export function bytesToHex(bytes) {
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Ethereum function selector: '0x' + first 4 bytes of keccak256(signature). */
export function functionSelector(signature) {
  return '0x' + bytesToHex(keccak256(signature).slice(0, 4));
}
