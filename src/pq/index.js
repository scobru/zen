// src/pq/index.js — Post-Quantum & Hybrid Cryptography (ML-DSA-65 + ML-KEM-768 + secp256k1)
//
// Supported curves:
//   "hybrid"    (aliases: "pqc", "pq", "secp256k1+ml-dsa-65")
//               combines classical secp256k1 with NIST ML-DSA-65 (signatures)
//               and ML-KEM-768 (hybrid key encapsulation via HKDF-SHA256).
//   "ml-dsa-65" (alias: "mldsa65")
//               pure post-quantum signatures (ML-DSA-65) + KEM (ML-KEM-768).
//
// Note: use only relative imports and standard module exports
// to stay compatible with lib/builder/zen.js.

import vendor from "./vendor.js";
import secp256k1 from "../curves/secp256k1.js";
import shim from "../shim.js";
import base62 from "../base62.js";
import keccak256 from "../keccak256.js";

const DSA_PUB_LEN = 1952;
const DSA_SEED_LEN = 32;
const DSA_SIG_LEN = 3309;
const KEM_PUB_LEN = 1184;
const KEM_SEED_LEN = 64;
const KEM_CT_LEN = 1088;

const HYB_PUB_RE = /^hyb1\.([A-Za-z0-9]{44}[01])\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const HYB_PRIV_RE = /^hyb1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const PQD_PUB_RE = /^pqd1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const PQD_PRIV_RE = /^pqd1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/;
const PQ_ID_RE = /^[A-Za-z0-9]{44}[23]$/;
const B64U_RE = /^[A-Za-z0-9_-]+$/;

const _B64_CHARS =
  "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const _B64_LUT = new Int16Array(128).fill(-1);
for (let i = 0; i < _B64_CHARS.length; i++) {
  _B64_LUT[_B64_CHARS.charCodeAt(i)] = i;
}

function bytesToB64u(bytes) {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  let out = "";
  let i = 0;
  for (; i + 2 < arr.length; i += 3) {
    const n = (arr[i] << 16) | (arr[i + 1] << 8) | arr[i + 2];
    out +=
      _B64_CHARS[(n >>> 18) & 63] +
      _B64_CHARS[(n >>> 12) & 63] +
      _B64_CHARS[(n >>> 6) & 63] +
      _B64_CHARS[n & 63];
  }
  const rem = arr.length - i;
  if (rem === 1) {
    const n = arr[i];
    out += _B64_CHARS[(n >>> 2) & 63] + _B64_CHARS[(n & 3) << 4];
  } else if (rem === 2) {
    const n = (arr[i] << 8) | arr[i + 1];
    out +=
      _B64_CHARS[(n >>> 10) & 63] +
      _B64_CHARS[(n >>> 4) & 63] +
      _B64_CHARS[(n & 15) << 2];
  }
  return out;
}

function b64uToBytes(str) {
  if (typeof str !== "string" || !str.length || !B64U_RE.test(str)) {
    throw new Error("Invalid base64url input");
  }
  const mod4 = str.length & 3;
  if (mod4 === 1) {
    throw new Error("Invalid base64url length");
  }
  const pad = mod4 === 0 ? 0 : 4 - mod4;
  const outLen = ((str.length + pad) * 3) / 4 - pad;
  const out = new Uint8Array(outLen);
  let oi = 0;
  let i = 0;
  for (; i + 3 < str.length; i += 4) {
    const a = _B64_LUT[str.charCodeAt(i)];
    const b = _B64_LUT[str.charCodeAt(i + 1)];
    const c = _B64_LUT[str.charCodeAt(i + 2)];
    const d = _B64_LUT[str.charCodeAt(i + 3)];
    if (a < 0 || b < 0 || c < 0 || d < 0) {
      throw new Error("Invalid base64url character");
    }
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[oi++] = (n >>> 16) & 255;
    out[oi++] = (n >>> 8) & 255;
    out[oi++] = n & 255;
  }
  const rem = str.length - i;
  if (rem === 2) {
    const a = _B64_LUT[str.charCodeAt(i)];
    const b = _B64_LUT[str.charCodeAt(i + 1)];
    if (a < 0 || b < 0 || (b & 15) !== 0) {
      throw new Error("Invalid base64url tail");
    }
    out[oi++] = (a << 2) | (b >>> 4);
  } else if (rem === 3) {
    const a = _B64_LUT[str.charCodeAt(i)];
    const b = _B64_LUT[str.charCodeAt(i + 1)];
    const c = _B64_LUT[str.charCodeAt(i + 2)];
    if (a < 0 || b < 0 || c < 0 || (c & 3) !== 0) {
      throw new Error("Invalid base64url tail");
    }
    out[oi++] = (a << 2) | (b >>> 4);
    out[oi++] = ((b & 15) << 4) | (c >>> 2);
  }
  return out;
}

async function sha256Raw(bytes) {
  const input = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const digest = await shim.subtle.digest("SHA-256", input);
  return new Uint8Array(digest);
}

async function hashRawToScalar(bytes) {
  const digest = await sha256Raw(bytes);
  return (secp256k1.bytesToBigInt(digest) % (secp256k1.N - 1n)) + 1n;
}

async function hkdfSha256(ikm, salt, info, len = 32) {
  const cryptoApi = shim.ossl || shim.subtle;
  const key = await cryptoApi.importKey(
    "raw",
    ikm instanceof Uint8Array ? ikm : new Uint8Array(ikm),
    "HKDF",
    false,
    ["deriveBits"],
  );
  const bits = await cryptoApi.deriveBits(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: salt instanceof Uint8Array ? salt : new Uint8Array(salt),
      info: info instanceof Uint8Array ? info : new Uint8Array(info),
    },
    key,
    len * 8,
  );
  return new Uint8Array(bits);
}

function toHex(bytes) {
  let out = "";
  for (let i = 0; i < bytes.length; i++) {
    out += bytes[i].toString(16).padStart(2, "0");
  }
  return out;
}

async function eip55FromHash20(hash20) {
  const addrHex = toHex(hash20);
  const ckHex = toHex(await keccak256(addrHex));
  let addr = "0x";
  for (let i = 0; i < 40; i++) {
    addr += parseInt(ckHex[i], 16) >= 8 ? addrHex[i].toUpperCase() : addrHex[i];
  }
  return addr;
}

async function evmAddressFromSecpPub(pubPoint) {
  const raw = new Uint8Array(64);
  raw.set(secp256k1.bigIntToBytes(pubPoint.x, 32), 0);
  raw.set(secp256k1.bigIntToBytes(pubPoint.y, 32), 32);
  const hash = await keccak256(raw);
  return eip55FromHash20(hash.slice(-20));
}

function canonicalPqCurve(name) {
  if (typeof name !== "string") return null;
  const k = name.toLowerCase();
  if (
    k === "hybrid" ||
    k === "pqc" ||
    k === "pq" ||
    k === "secp256k1+ml-dsa-65"
  ) {
    return "hybrid";
  }
  if (k === "ml-dsa-65" || k === "mldsa65") {
    return "ml-dsa-65";
  }
  return null;
}

function isPqCurve(name) {
  return Boolean(canonicalPqCurve(name));
}

function isPqPub(s) {
  return (
    typeof s === "string" && (HYB_PUB_RE.test(s) || PQD_PUB_RE.test(s))
  );
}

function isPqPriv(s) {
  return (
    typeof s === "string" && (HYB_PRIV_RE.test(s) || PQD_PRIV_RE.test(s))
  );
}

function isPqId(s) {
  return typeof s === "string" && PQ_ID_RE.test(s);
}

function curveFromPqKey(s) {
  if (typeof s !== "string") return null;
  if (s.startsWith("hyb1.")) return "hybrid";
  if (s.startsWith("pqd1.")) return "ml-dsa-65";
  return null;
}

async function computePqId(pubStr) {
  if (typeof pubStr !== "string") {
    throw new Error("Invalid PQ public key");
  }
  let suffix;
  if (HYB_PUB_RE.test(pubStr)) {
    suffix = "2";
  } else if (PQD_PUB_RE.test(pubStr)) {
    suffix = "3";
  } else {
    throw new Error("Invalid PQ public key format");
  }
  const digest = await sha256Raw(
    secp256k1.concatBytes(shim.toBytes("ZEN|id|"), shim.toBytes(pubStr)),
  );
  return base62.bufToB62Fixed(digest, 44) + suffix;
}

async function pubMatches(targetPub, candidate) {
  const candPub =
    candidate && typeof candidate === "object" ? candidate.pub : candidate;
  const candId =
    candidate && typeof candidate === "object" ? candidate.id : null;
  if (!targetPub || (!candPub && !candId)) {
    return false;
  }
  if (targetPub === candPub || (candId && targetPub === candId)) {
    return true;
  }
  if (isPqId(targetPub) && isPqPub(candPub)) {
    return (await computePqId(candPub)) === targetPub;
  }
  if (isPqPub(targetPub) && isPqId(candPub)) {
    return (await computePqId(targetPub)) === candPub;
  }
  return false;
}

// Bounded LRU cache (max 64 entries) for expanded secret keys
const _KEY_CACHE_MAX = 64;
const _keyCache = new Map();

function _cacheGet(privStr) {
  const entry = _keyCache.get(privStr);
  if (!entry) return null;
  _keyCache.delete(privStr);
  _keyCache.set(privStr, entry);
  return entry;
}

function _cacheSet(privStr, entry) {
  if (_keyCache.has(privStr)) {
    _keyCache.delete(privStr);
  } else if (_keyCache.size >= _KEY_CACHE_MAX) {
    const oldest = _keyCache.keys().next().value;
    _keyCache.delete(oldest);
  }
  _keyCache.set(privStr, entry);
}

function parsePqPub(pubStr) {
  if (typeof pubStr !== "string") {
    throw new Error("PQ public key must be a string");
  }
  let m = HYB_PUB_RE.exec(pubStr);
  if (m) {
    const secpPubStr = m[1];
    const secpPt = secp256k1.parsePub(secpPubStr);
    const dsaPub = b64uToBytes(m[2]);
    const kemPub = b64uToBytes(m[3]);
    if (dsaPub.length !== DSA_PUB_LEN || kemPub.length !== KEM_PUB_LEN) {
      throw new Error("Invalid hybrid public key component lengths");
    }
    return {
      curve: "hybrid",
      secpPubStr,
      secpPt,
      dsaPub,
      kemPub,
      pub: pubStr,
    };
  }
  m = PQD_PUB_RE.exec(pubStr);
  if (m) {
    const dsaPub = b64uToBytes(m[1]);
    const kemPub = b64uToBytes(m[2]);
    if (dsaPub.length !== DSA_PUB_LEN || kemPub.length !== KEM_PUB_LEN) {
      throw new Error("Invalid ML-DSA-65 public key component lengths");
    }
    return {
      curve: "ml-dsa-65",
      secpPubStr: null,
      secpPt: null,
      dsaPub,
      kemPub,
      pub: pubStr,
    };
  }
  throw new Error("Unrecognized PQ public key format");
}

function parsePqPrivSeeds(privStr) {
  if (typeof privStr !== "string") {
    throw new Error("PQ private key must be a string");
  }
  let m = HYB_PRIV_RE.exec(privStr);
  if (m) {
    const secpBytes = b64uToBytes(m[1]);
    const dsaSeed = b64uToBytes(m[2]);
    const kemSeed = b64uToBytes(m[3]);
    if (
      secpBytes.length !== 32 ||
      dsaSeed.length !== DSA_SEED_LEN ||
      kemSeed.length !== KEM_SEED_LEN
    ) {
      throw new Error("Invalid hybrid private key seed lengths");
    }
    const secpPriv = secp256k1.assertScalar(
      secp256k1.bytesToBigInt(secpBytes),
      "Hybrid secp256k1 key",
    );
    return { curve: "hybrid", secpPriv, secpBytes, dsaSeed, kemSeed };
  }
  m = PQD_PRIV_RE.exec(privStr);
  if (m) {
    const dsaSeed = b64uToBytes(m[1]);
    const kemSeed = b64uToBytes(m[2]);
    if (dsaSeed.length !== DSA_SEED_LEN || kemSeed.length !== KEM_SEED_LEN) {
      throw new Error("Invalid ML-DSA-65 private key seed lengths");
    }
    return {
      curve: "ml-dsa-65",
      secpPriv: null,
      secpBytes: null,
      dsaSeed,
      kemSeed,
    };
  }
  throw new Error("Unrecognized PQ private key format");
}

async function buildExpandedFromSeeds({ curve, secpPriv, dsaSeed, kemSeed }) {
  const { publicKey: dsaPub, secretKey: dsaPriv } =
    vendor.ml_dsa65.keygen(dsaSeed);
  const { publicKey: kemPub, secretKey: kemPriv } =
    vendor.ml_kem768.keygen(kemSeed);

  if (curve === "hybrid") {
    const secpBytes = secp256k1.bigIntToBytes(secpPriv, 32);
    const secpPt = secp256k1.publicFromPrivate(secpPriv);
    const secpPubStr = secp256k1.pointToPub(secpPt);
    const priv =
      "hyb1." +
      bytesToB64u(secpBytes) +
      "." +
      bytesToB64u(dsaSeed) +
      "." +
      bytesToB64u(kemSeed);
    const pub =
      "hyb1." +
      secpPubStr +
      "." +
      bytesToB64u(dsaPub) +
      "." +
      bytesToB64u(kemPub);
    const id = await computePqId(pub);
    const address = await evmAddressFromSecpPub(secpPt);
    const entry = {
      curve,
      secpPriv,
      secpPt,
      secpPubStr,
      dsaSeed,
      dsaPub,
      dsaPriv,
      kemSeed,
      kemPub,
      kemPriv,
      pub,
      priv,
      id,
      address,
    };
    _cacheSet(priv, entry);
    return entry;
  }

  const priv = "pqd1." + bytesToB64u(dsaSeed) + "." + bytesToB64u(kemSeed);
  const pub = "pqd1." + bytesToB64u(dsaPub) + "." + bytesToB64u(kemPub);
  const id = await computePqId(pub);
  const dsaHash = await keccak256(dsaPub);
  const address = await eip55FromHash20(dsaHash.slice(-20));
  const entry = {
    curve: "ml-dsa-65",
    secpPriv: null,
    secpPt: null,
    secpPubStr: null,
    dsaSeed,
    dsaPub,
    dsaPriv,
    kemSeed,
    kemPub,
    kemPriv,
    pub,
    priv,
    id,
    address,
  };
  _cacheSet(priv, entry);
  return entry;
}

async function expandPqPriv(privStr, expectedCurve) {
  const cached = _cacheGet(privStr);
  if (cached) {
    if (expectedCurve && cached.curve !== expectedCurve) {
      throw new Error(
        "PQ key curve mismatch: expected " +
          expectedCurve +
          ", got " +
          cached.curve,
      );
    }
    return cached;
  }
  const seeds = parsePqPrivSeeds(privStr);
  if (expectedCurve && seeds.curve !== expectedCurve) {
    throw new Error(
      "PQ key curve mismatch: expected " +
        expectedCurve +
        ", got " +
        seeds.curve,
    );
  }
  return buildExpandedFromSeeds(seeds);
}

async function deriveSecpPriv(priv, seedBytes, label) {
  for (let i = 0; i < 100; i++) {
    const tag = shim.toBytes(label + (i ? i : ""));
    const off = await hashRawToScalar(secp256k1.concatBytes(tag, seedBytes));
    const d = secp256k1.mod(priv + off, secp256k1.N);
    if (d !== 0n) {
      return d;
    }
  }
  throw new Error("Failed to derive non-zero hybrid secp256k1 key");
}

async function generatePqPair(curveName, opt) {
  opt = opt || {};
  const curve = canonicalPqCurve(curveName);
  if (!curve) {
    throw new Error("Unknown PQ curve: " + curveName);
  }
  if (opt.format && opt.format !== "zen") {
    throw new Error(
      "Format '" + opt.format + "' is not supported for curve '" + curve + "'",
    );
  }

  // 1. Additive / hierarchical derivation from existing priv + seed
  if (opt.seed && opt.priv) {
    const base = parsePqPrivSeeds(opt.priv);
    if (base.curve !== curve) {
      throw new Error("Private key curve does not match " + curve);
    }
    const seedBytes = shim.toBytes(opt.seed);
    let secpPriv = null;
    if (curve === "hybrid") {
      secpPriv = await deriveSecpPriv(
        base.secpPriv,
        seedBytes,
        "ZEN|DERIVE|hybrid|secp256k1|",
      );
    }
    const dsaSeed = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|DERIVE|" + curve + "|dsa|"),
        base.dsaSeed,
        seedBytes,
      ),
    );
    const kemD = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|DERIVE|" + curve + "|kem|d|"),
        base.kemSeed,
        seedBytes,
      ),
    );
    const kemZ = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|DERIVE|" + curve + "|kem|z|"),
        base.kemSeed,
        seedBytes,
      ),
    );
    const kemSeed = secp256k1.concatBytes(kemD, kemZ);
    const exp = await buildExpandedFromSeeds({
      curve,
      secpPriv,
      dsaSeed,
      kemSeed,
    });
    return {
      curve: exp.curve,
      pub: exp.pub,
      priv: exp.priv,
      id: exp.id,
      address: exp.address,
    };
  }

  // 2. Restore full keypair from opt.priv
  if (opt.priv) {
    const exp = await expandPqPriv(opt.priv, curve);
    return {
      curve: exp.curve,
      pub: exp.pub,
      priv: exp.priv,
      id: exp.id,
      address: exp.address,
    };
  }

  // 3. Public-only restore from opt.pub
  if (opt.pub) {
    const parsed = parsePqPub(opt.pub);
    if (parsed.curve !== curve) {
      throw new Error("Public key curve does not match " + curve);
    }
    const id = await computePqId(parsed.pub);
    const address =
      curve === "hybrid"
        ? await evmAddressFromSecpPub(parsed.secpPt)
        : await eip55FromHash20((await keccak256(parsed.dsaPub)).slice(-20));
    return {
      curve: parsed.curve,
      pub: parsed.pub,
      id,
      address,
    };
  }

  // 4. Deterministic from seed or fresh random
  const seedBytes =
    opt.seed !== undefined && opt.seed !== null
      ? shim.toBytes(opt.seed)
      : shim.random(32);

  let secpPriv = null;
  if (curve === "hybrid") {
    secpPriv = await hashRawToScalar(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|hybrid|secp256k1|sign|"),
        seedBytes,
      ),
    );
  }
  const dsaSeed = await sha256Raw(
    secp256k1.concatBytes(
      shim.toBytes("ZEN|" + curve + "|ml-dsa-65|"),
      seedBytes,
    ),
  );
  const kemD = await sha256Raw(
    secp256k1.concatBytes(
      shim.toBytes("ZEN|" + curve + "|ml-kem-768|d|"),
      seedBytes,
    ),
  );
  const kemZ = await sha256Raw(
    secp256k1.concatBytes(
      shim.toBytes("ZEN|" + curve + "|ml-kem-768|z|"),
      seedBytes,
    ),
  );
  const kemSeed = secp256k1.concatBytes(kemD, kemZ);

  const exp = await buildExpandedFromSeeds({
    curve,
    secpPriv,
    dsaSeed,
    kemSeed,
  });
  return {
    curve: exp.curve,
    pub: exp.pub,
    priv: exp.priv,
    id: exp.id,
    address: exp.address,
  };
}

async function computeBoundDigest(curve, id, hashBytes) {
  const domain =
    curve === "hybrid"
      ? "ZEN|hybrid-sig-v1|" + id + "|"
      : "ZEN|mldsa65-sig-v1|" + id + "|";
  return sha256Raw(secp256k1.concatBytes(shim.toBytes(domain), hashBytes));
}

async function signSecpPrehash(secpPriv, digestBytes) {
  for (let i = 0; i < 16; i++) {
    const k = await secp256k1.deterministicK(secpPriv, digestBytes, i);
    const pt = secp256k1.pointMultiplyG(k);
    if (!pt) continue;
    const r = secp256k1.mod(pt.x, secp256k1.N);
    if (!r) continue;
    let s = secp256k1.mod(
      secp256k1.modInv(k, secp256k1.N) *
        (secp256k1.mod(secp256k1.bytesToBigInt(digestBytes), secp256k1.N) +
          r * secpPriv),
      secp256k1.N,
    );
    if (!s) continue;
    let v = Number(pt.y & 1n);
    if (s > secp256k1.HALF_N) {
      s = secp256k1.N - s;
      v ^= 1;
    }
    const sig = secp256k1.concatBytes(
      secp256k1.bigIntToBytes(r, 32),
      secp256k1.bigIntToBytes(s, 32),
    );
    return base62.bufToB62Fixed(sig, 86) + v;
  }
  throw new Error("Failed to sign classical secp256k1 component");
}

async function signPq(data, pair, opt) {
  opt = opt || {};
  if (data === undefined) {
    throw new Error("`undefined` not allowed.");
  }
  if (!pair || typeof pair === "function" || !pair.priv) {
    throw new Error("No signing key.");
  }
  const expectedCurve = pair.curve ? canonicalPqCurve(pair.curve) : null;
  const exp = await expandPqPriv(pair.priv, expectedCurve);
  const msg = await secp256k1.normalizeMessage(data);
  const h = await secp256k1.shaBytes(msg);
  const hBound = await computeBoundDigest(exp.curve, exp.id, h);

  const dsaSig = vendor.ml_dsa65.sign(hBound, exp.dsaPriv, {
    extraEntropy: false,
  });
  const dsaSigB64u = bytesToB64u(dsaSig);
  const embedPub = opt.embedPub === false ? "" : exp.pub;

  const msgStr = typeof msg === "string" ? msg : await shim.stringify(msg);
  const msgB62 = base62.bufToB62Ct(new shim.TextEncoder().encode(msgStr));

  if (exp.curve === "hybrid") {
    const secpSigV = await signSecpPrehash(exp.secpPriv, hBound);
    return (
      "zpq1/hybrid/" +
      secpSigV +
      "/" +
      dsaSigB64u +
      "/" +
      embedPub +
      ":" +
      msgB62
    );
  }

  return (
    "zpq1/ml-dsa-65/" + dsaSigB64u + "/" + embedPub + ":" + msgB62
  );
}

function parsePqSigFields(curve, sigStr) {
  if (typeof sigStr !== "string") {
    throw new Error("Signature did not match");
  }
  const parts = sigStr.split("/");
  if (curve === "hybrid") {
    if (parts.length !== 3) {
      throw new Error("Signature did not match");
    }
    const [secpSigV, dsaSig, pub] = parts;
    if (
      secpSigV.length !== 87 ||
      !/^[0-9A-Za-z]{86}[01]$/.test(secpSigV) ||
      !dsaSig
    ) {
      throw new Error("Signature did not match");
    }
    return {
      secpSig: secpSigV.slice(0, 86),
      v: parseInt(secpSigV[86], 10),
      dsaSig,
      pub: pub || "",
    };
  }
  if (curve === "ml-dsa-65") {
    if (parts.length !== 2) {
      throw new Error("Signature did not match");
    }
    const [dsaSig, pub] = parts;
    if (!dsaSig) {
      throw new Error("Signature did not match");
    }
    return {
      secpSig: null,
      v: 0,
      dsaSig,
      pub: pub || "",
    };
  }
  throw new Error("Signature did not match");
}

async function verifyPq(msgObj, pairOrPub) {
  const curve = canonicalPqCurve(msgObj && msgObj.c);
  if (!curve) {
    throw new Error("Signature did not match");
  }
  const fields = parsePqSigFields(curve, msgObj.s);
  const expected =
    pairOrPub && typeof pairOrPub === "object"
      ? pairOrPub.pub || pairOrPub.id
      : pairOrPub;

  let signerPub;
  if (expected) {
    if (isPqPub(expected)) {
      if (fields.pub && fields.pub !== expected) {
        throw new Error("Signature did not match");
      }
      signerPub = expected;
    } else if (isPqId(expected)) {
      if (!fields.pub) {
        throw new Error("Public key required for PQ verification");
      }
      const computedId = await computePqId(fields.pub);
      if (computedId !== expected) {
        throw new Error("Signature did not match");
      }
      signerPub = fields.pub;
    } else {
      throw new Error("Signature did not match");
    }
  } else {
    if (!fields.pub) {
      throw new Error("Public key required for PQ verification");
    }
    signerPub = fields.pub;
  }

  let parsedPub;
  try {
    parsedPub = parsePqPub(signerPub);
  } catch (_) {
    throw new Error("Signature did not match");
  }
  if (parsedPub.curve !== curve) {
    throw new Error("Signature did not match");
  }

  const id = await computePqId(signerPub);
  const h = await secp256k1.shaBytes(msgObj.m);
  const hBound = await computeBoundDigest(curve, id, h);

  if (curve === "hybrid") {
    try {
      const sigBytes = new Uint8Array(base62.b62ToBuf(fields.secpSig, 64));
      const { r, s } = secp256k1.parseSignature(sigBytes);
      const z = secp256k1.mod(secp256k1.bytesToBigInt(hBound), secp256k1.N);
      const w = secp256k1.modInv(s, secp256k1.N);
      const u1 = secp256k1.mod(z * w, secp256k1.N);
      const u2 = secp256k1.mod(r * w, secp256k1.N);
      const res = secp256k1.pointAdd(
        secp256k1.pointMultiplyG(u1),
        secp256k1.pointMultiply(u2, parsedPub.secpPt),
      );
      if (!res || secp256k1.mod(res.x, secp256k1.N) !== r) {
        throw new Error("Signature did not match");
      }
      const recPt = secp256k1.recoverPub(fields.v, r, s, hBound);
      if (secp256k1.pointToPub(recPt) !== parsedPub.secpPubStr) {
        throw new Error("Signature did not match");
      }
    } catch (_) {
      throw new Error("Signature did not match");
    }
  }

  let dsaSigBytes;
  try {
    dsaSigBytes = b64uToBytes(fields.dsaSig);
  } catch (_) {
    throw new Error("Signature did not match");
  }
  if (dsaSigBytes.length !== DSA_SIG_LEN) {
    throw new Error("Signature did not match");
  }

  let dsaOk = false;
  try {
    dsaOk = vendor.ml_dsa65.verify(dsaSigBytes, hBound, parsedPub.dsaPub);
  } catch (_) {
    dsaOk = false;
  }
  if (!dsaOk) {
    throw new Error("Signature did not match");
  }

  return typeof msgObj.m === "string" && secp256k1.settings.check(msgObj.m)
    ? msgObj.m
    : await secp256k1.settings.parse(msgObj.m);
}

async function recoverPq(msgObj, opt) {
  opt = opt || {};
  const curve = canonicalPqCurve(msgObj && msgObj.c);
  if (!curve) {
    throw new Error("Not a PQ signature");
  }
  const fields = parsePqSigFields(curve, msgObj.s);
  if (!fields.pub) {
    throw new Error("Public key not embedded in PQ signature");
  }
  await verifyPq(msgObj, fields.pub);
  if (opt.format === "id") {
    return computePqId(fields.pub);
  }
  return fields.pub;
}

async function encapsulatePq(peer) {
  const peerPub = peer && typeof peer === "object" && peer.pub ? peer.pub : peer;
  if (!isPqPub(peerPub)) {
    throw new Error(
      "ZEN.encapsulate requires a PQ or hybrid public key (hyb1... or pqd1...)",
    );
  }
  const parsed = parsePqPub(peerPub);

  if (parsed.curve === "hybrid") {
    const ephPriv = await secp256k1.randomScalar();
    const ephPt = secp256k1.publicFromPrivate(ephPriv);
    const ephPub45 = secp256k1.pointToPub(ephPt);
    const sharedPt = secp256k1.pointMultiply(ephPriv, parsed.secpPt);
    if (!sharedPt) {
      throw new Error("Could not derive shared secret");
    }
    const ssEcdh = secp256k1.compactPoint(sharedPt);
    const { cipherText: kemCt, sharedSecret: ssPq } =
      vendor.ml_kem768.encapsulate(parsed.kemPub);

    const info = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|hybrid-kem-v1|"),
        kemCt,
        secp256k1.compactPoint(ephPt),
        secp256k1.compactPoint(parsed.secpPt),
        parsed.kemPub,
      ),
    );
    const ss = await hkdfSha256(
      secp256k1.concatBytes(ssPq, ssEcdh),
      new Uint8Array(32),
      info,
      32,
    );
    return {
      secret: base62.bufToB62Fixed(ss, 44),
      capsule: "zkem1/hybrid/" + ephPub45 + "/" + bytesToB64u(kemCt),
    };
  }

  const { cipherText: kemCt, sharedSecret: ssPq } =
    vendor.ml_kem768.encapsulate(parsed.kemPub);
  const info = await sha256Raw(
    secp256k1.concatBytes(
      shim.toBytes("ZEN|mlkem768-v1|"),
      kemCt,
      parsed.kemPub,
    ),
  );
  const ss = await hkdfSha256(ssPq, new Uint8Array(32), info, 32);
  return {
    secret: base62.bufToB62Fixed(ss, 44),
    capsule: "zkem1/ml-kem-768/" + bytesToB64u(kemCt),
  };
}

async function decapsulatePq(capsule, pair) {
  if (typeof capsule !== "string") {
    throw new Error("Invalid PQ capsule format");
  }
  if (!pair || typeof pair !== "object" || !pair.priv || !isPqPriv(pair.priv)) {
    throw new Error("ZEN.decapsulate requires a PQ or hybrid private keypair");
  }
  const exp = await expandPqPriv(pair.priv);

  if (capsule.startsWith("zkem1/hybrid/")) {
    if (exp.curve !== "hybrid") {
      throw new Error("Capsule curve 'hybrid' does not match keypair curve");
    }
    const parts = capsule.split("/");
    if (parts.length !== 4 || parts[0] !== "zkem1" || parts[1] !== "hybrid") {
      throw new Error("Invalid PQ capsule format");
    }
    const ephPt = secp256k1.parsePub(parts[2]);
    const kemCt = b64uToBytes(parts[3]);
    if (kemCt.length !== KEM_CT_LEN) {
      throw new Error("Invalid ML-KEM-768 ciphertext length");
    }
    const sharedPt = secp256k1.pointMultiply(exp.secpPriv, ephPt);
    if (!sharedPt) {
      throw new Error("Could not derive shared secret");
    }
    const ssEcdh = secp256k1.compactPoint(sharedPt);
    const ssPq = vendor.ml_kem768.decapsulate(kemCt, exp.kemPriv);
    const info = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|hybrid-kem-v1|"),
        kemCt,
        secp256k1.compactPoint(ephPt),
        secp256k1.compactPoint(exp.secpPt),
        exp.kemPub,
      ),
    );
    const ss = await hkdfSha256(
      secp256k1.concatBytes(ssPq, ssEcdh),
      new Uint8Array(32),
      info,
      32,
    );
    return base62.bufToB62Fixed(ss, 44);
  }

  if (capsule.startsWith("zkem1/ml-kem-768/")) {
    const parts = capsule.split("/");
    if (
      parts.length !== 3 ||
      parts[0] !== "zkem1" ||
      parts[1] !== "ml-kem-768"
    ) {
      throw new Error("Invalid PQ capsule format");
    }
    const kemCt = b64uToBytes(parts[2]);
    if (kemCt.length !== KEM_CT_LEN) {
      throw new Error("Invalid ML-KEM-768 ciphertext length");
    }
    const ssPq = vendor.ml_kem768.decapsulate(kemCt, exp.kemPriv);
    const info = await sha256Raw(
      secp256k1.concatBytes(
        shim.toBytes("ZEN|mlkem768-v1|"),
        kemCt,
        exp.kemPub,
      ),
    );
    const ss = await hkdfSha256(ssPq, new Uint8Array(32), info, 32);
    return base62.bufToB62Fixed(ss, 44);
  }

  throw new Error("Invalid PQ capsule format");
}

async function extractHybridSecp(keyOrPair) {
  if (typeof keyOrPair === "string") {
    if (HYB_PUB_RE.test(keyOrPair)) {
      return parsePqPub(keyOrPair).secpPubStr;
    }
    if (HYB_PRIV_RE.test(keyOrPair)) {
      const exp = await expandPqPriv(keyOrPair, "hybrid");
      return {
        priv: secp256k1.scalarToString(exp.secpPriv),
        pub: exp.secpPubStr,
        curve: "secp256k1",
      };
    }
    return keyOrPair;
  }
  if (keyOrPair && typeof keyOrPair === "object") {
    if (keyOrPair.priv && HYB_PRIV_RE.test(keyOrPair.priv)) {
      const exp = await expandPqPriv(keyOrPair.priv, "hybrid");
      return {
        priv: secp256k1.scalarToString(exp.secpPriv),
        pub: exp.secpPubStr,
        curve: "secp256k1",
      };
    }
    if (keyOrPair.pub && HYB_PUB_RE.test(keyOrPair.pub)) {
      return parsePqPub(keyOrPair.pub).secpPubStr;
    }
  }
  return keyOrPair;
}

const pq = {
  canonicalPqCurve,
  isPqCurve,
  isPqPub,
  isPqPriv,
  isPqId,
  curveFromPqKey,
  computePqId,
  pubMatches,
  parsePqPub,
  generatePqPair,
  signPq,
  verifyPq,
  recoverPq,
  encapsulatePq,
  decapsulatePq,
  extractHybridSecp,
};

export {
  canonicalPqCurve,
  isPqCurve,
  isPqPub,
  isPqPriv,
  isPqId,
  curveFromPqKey,
  computePqId,
  pubMatches,
  parsePqPub,
  generatePqPair,
  signPq,
  verifyPq,
  recoverPq,
  encapsulatePq,
  decapsulatePq,
  extractHybridSecp,
};
export default pq;
