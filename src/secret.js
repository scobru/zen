import crv from "./curves.js";
import { cryptoErr, cbOk } from "./err.js";
import {
  canonicalPqCurve,
  isPqPub,
  isPqPriv,
  extractHybridSecp,
} from "./pq/index.js";

async function secret(peer, pair, cb, opt) {
  try {
    opt = opt || {};
    let privKey = (pair && pair.priv) || null;
    if (!pair || !privKey) {
      throw new Error("No secret mix.");
    }
    let peerPub = (peer && peer.pub) || peer;
    if (
      canonicalPqCurve(pair.curve) === "ml-dsa-65" ||
      (typeof privKey === "string" && privKey.startsWith("pqd1.")) ||
      (typeof peerPub === "string" && peerPub.startsWith("pqd1."))
    ) {
      throw new Error(
        "Pure PQ keys require KEM key exchange: use ZEN.encapsulate(peer) and ZEN.decapsulate(capsule, pair)",
      );
    }
    let curveName = pair.curve;
    if (
      canonicalPqCurve(pair.curve) === "hybrid" ||
      isPqPriv(privKey) ||
      isPqPub(peerPub)
    ) {
      if (isPqPriv(privKey)) {
        const extracted = await extractHybridSecp(pair);
        privKey = extracted.priv;
        curveName = "secp256k1";
      }
      if (isPqPub(peerPub)) {
        peerPub = await extractHybridSecp(peerPub);
      }
    }
    const c = crv(curveName);
    const pt = c.parsePub(peerPub);
    const priv = c.parseScalar(privKey, "Signing key");
    const shared = c.pointMultiply(priv, pt);
    if (!shared) {
      throw new Error("Could not derive shared secret");
    }
    const h = await c.shaBytes(c.compactPoint(shared));
    const out = c.base62.bufToB62(h);
    return cbOk(cb, out);
  } catch (e) {
    return cryptoErr(e, cb);
  }
}

export { secret };
export default secret;
