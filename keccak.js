/**
 * Pure-JS Ethereum Keccak-256 & EVM ABI helpers for MixBSC (zero external deps).
 */
export const MASK64 = 0xffffffffffffffffn;
const RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n
];
const RHO = [
  0, 1, 62, 28, 27, 36, 44, 6, 55, 20, 3, 10, 43,
  25, 39, 41, 45, 15, 21, 8, 18, 2, 61, 56, 14
];

function rotl64(x, n) {
  if (n === 0) return x;
  const bn = BigInt(n);
  return ((x << bn) | (x >> (64n - bn))) & MASK64;
}

function keccakF1600(state) {
  const C = new Array(5), D = new Array(5), B = new Array(25);
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) C[x] = state[x] ^ state[x + 5] ^ state[x + 10] ^ state[x + 15] ^ state[x + 20];
    for (let x = 0; x < 5; x++) D[x] = C[(x + 4) % 5] ^ rotl64(C[(x + 1) % 5], 1);
    for (let i = 0; i < 25; i++) state[i] ^= D[i % 5];
    for (let x = 0; x < 5; x++) {
      for (let y = 0; y < 5; y++) {
        const idx = x + 5 * y;
        B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl64(state[idx], RHO[idx]);
      }
    }
    for (let y = 0; y < 5; y++) {
      const y5 = 5 * y;
      for (let x = 0; x < 5; x++) state[y5 + x] = B[y5 + x] ^ ((~B[y5 + ((x + 1) % 5)] & MASK64) & B[y5 + ((x + 2) % 5)]);
    }
    state[0] ^= RC[round];
  }
}

export function keccak256Bytes(inputBytes) {
  const rate = 136;
  const state = new Array(25).fill(0n);
  const len = inputBytes.length;
  const padLen = rate - (len % rate);
  const padded = new Uint8Array(len + padLen);
  padded.set(inputBytes);
  padded[len] ^= 0x01;
  padded[padded.length - 1] ^= 0x80;
  for (let offset = 0; offset < padded.length; offset += rate) {
    for (let i = 0; i < 17; i++) {
      const j = offset + i * 8;
      let lane = 0n;
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(padded[j + b]);
      state[i] ^= lane;
    }
    keccakF1600(state);
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 4; i++) {
    let lane = state[i];
    for (let b = 0; b < 8; b++) { out[i * 8 + b] = Number(lane & 0xffn); lane >>= 8n; }
  }
  return out;
}

export function bytesToHex(bytes, prefix = true) {
  let s = prefix ? '0x' : '';
  for (let i = 0; i < bytes.length; i++) s += bytes[i].toString(16).padStart(2, '0');
  return s;
}

export function keccak256Hex(str) {
  return bytesToHex(keccak256Bytes(new TextEncoder().encode(str)), true);
}

export function selector4(sig) {
  return keccak256Hex(sig).slice(0, 10);
}

export function encodeAddress(addr) {
  return addr.replace(/^0x/i, '').toLowerCase().padStart(64, '0');
}

export function toChecksumAddress(addr) {
  const clean = addr.toLowerCase().replace(/^0x/, '').padStart(40, '0');
  const hash = bytesToHex(keccak256Bytes(new TextEncoder().encode(clean)), false);
  let out = '0x';
  for (let i = 0; i < 40; i++) out += parseInt(hash[i], 16) >= 8 ? clean[i].toUpperCase() : clean[i];
  return out;
}

export function formatUnits18(weiBigInt, decimals = 4) {
  const whole = weiBigInt / 1000000000000000000n;
  const frac = (weiBigInt % 1000000000000000000n).toString().padStart(18, '0').slice(0, decimals).replace(/0+$/, '');
  return whole.toString() + (frac ? '.' + frac : '');
}

export async function sha256Hex(str) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return '0x' + bytesToHex(new Uint8Array(d), false);
}

export function maskResidentialIp(ip) {
  if (!ip || !ip.includes('.')) return ip || '--';
  const parts = ip.split('.');
  if (parts.length !== 4) return ip;
  return `${parts[0]}.${parts[1]}.***.***`;
}
