// Post-Quantum & Hybrid Cryptography tests (ML-DSA-65 + ML-KEM-768 + secp256k1)
import assert from "assert";
import ZEN from "../../zen.js";
import { buildStatus, signStatus } from "../../lib/status.js";

function makeZen() {
  return new ZEN({
    peers: [],
    axe: false,
    multicast: false,
    stats: false,
  });
}

function flipB62Char(ch) {
  return ch === "A" ? "B" : "A";
}

function flipB64uChar(ch) {
  return ch === "A" ? "B" : "A";
}

describe("ZEN PQ — keypairs (hybrid & ml-dsa-65)", function () {
  this.timeout(30 * 1000);

  it("generates hybrid pair with hyb1 keys, 45-char id ending in '2', and EVM address", async function () {
    const p = await ZEN.pair(null, { curve: "hybrid" });
    assert.strictEqual(p.curve, "hybrid");
    assert.ok(p.pub.startsWith("hyb1."), "hybrid pub starts with hyb1.");
    assert.ok(p.priv.startsWith("hyb1."), "hybrid priv starts with hyb1.");
    assert.match(p.id, /^[0-9A-Za-z]{44}2$/, "hybrid id is 45-char base62 ending in 2");
    assert.match(p.address, /^0x[0-9a-fA-F]{40}$/, "hybrid has EIP-55 address");
  });

  it("supports aliases 'pqc', 'pq', 'secp256k1+ml-dsa-65' for hybrid", async function () {
    const seed = "pq-alias-determinism";
    const h0 = await ZEN.pair(null, { seed, curve: "hybrid" });
    const h1 = await ZEN.pair(null, { seed, curve: "pqc" });
    const h2 = await ZEN.pair(null, { seed, curve: "pq" });
    const h3 = await ZEN.pair(null, { seed, curve: "secp256k1+ml-dsa-65" });
    assert.strictEqual(h1.pub, h0.pub);
    assert.strictEqual(h2.pub, h0.pub);
    assert.strictEqual(h3.pub, h0.pub);
    assert.strictEqual(h1.priv, h0.priv);
  });

  it("generates pure ml-dsa-65 pair with pqd1 keys and 45-char id ending in '3'", async function () {
    const p = await ZEN.pair(null, { curve: "ml-dsa-65" });
    assert.strictEqual(p.curve, "ml-dsa-65");
    assert.ok(p.pub.startsWith("pqd1."), "pq pub starts with pqd1.");
    assert.ok(p.priv.startsWith("pqd1."), "pq priv starts with pqd1.");
    assert.match(p.id, /^[0-9A-Za-z]{44}3$/, "ml-dsa-65 id is 45-char base62 ending in 3");
    assert.match(p.address, /^0x[0-9a-fA-F]{40}$/);

    const alias = await ZEN.pair(null, { seed: "mldsa-alias", curve: "mldsa65" });
    const canon = await ZEN.pair(null, { seed: "mldsa-alias", curve: "ml-dsa-65" });
    assert.strictEqual(alias.pub, canon.pub);
    assert.strictEqual(alias.curve, "ml-dsa-65");
  });

  it("deterministic seed is domain-separated from classical secp256k1", async function () {
    const seed = "shared-seed-domain-sep";
    const secp = await ZEN.pair(null, { seed });
    const hyb1 = await ZEN.pair(null, { seed, curve: "hybrid" });
    const hyb2 = await ZEN.pair(null, { seed, curve: "hybrid" });
    assert.strictEqual(hyb1.pub, hyb2.pub);
    assert.strictEqual(hyb1.priv, hyb2.priv);
    assert.strictEqual(hyb1.id, hyb2.id);
    assert.notStrictEqual(hyb1.address, secp.address);
    assert.notStrictEqual(hyb1.pub.split(".")[1], secp.pub);
  });

  it("restores full keypair from priv and public-only from pub", async function () {
    for (const curve of ["hybrid", "ml-dsa-65"]) {
      const orig = await ZEN.pair(null, { curve });
      const fromPriv = await ZEN.pair(null, { priv: orig.priv });
      assert.strictEqual(fromPriv.curve, curve);
      assert.strictEqual(fromPriv.pub, orig.pub);
      assert.strictEqual(fromPriv.priv, orig.priv);
      assert.strictEqual(fromPriv.id, orig.id);
      assert.strictEqual(fromPriv.address, orig.address);

      const fromPub = await ZEN.pair(null, { pub: orig.pub });
      assert.strictEqual(fromPub.curve, curve);
      assert.strictEqual(fromPub.pub, orig.pub);
      assert.strictEqual(fromPub.id, orig.id);
      assert.strictEqual(fromPub.address, orig.address);
      assert.strictEqual(fromPub.priv, undefined);
    }
  });

  it("derives deterministic child pairs from priv + seed", async function () {
    for (const curve of ["hybrid", "ml-dsa-65"]) {
      const base = await ZEN.pair(null, { curve });
      const c1 = await ZEN.pair(null, { priv: base.priv, seed: "child-1" });
      const c2 = await ZEN.pair(null, { priv: base.priv, seed: "child-1" });
      const c3 = await ZEN.pair(null, { priv: base.priv, seed: "child-2" });
      assert.strictEqual(c1.pub, c2.pub);
      assert.strictEqual(c1.priv, c2.priv);
      assert.notStrictEqual(c1.pub, base.pub);
      assert.notStrictEqual(c1.pub, c3.pub);
    }
  });
});

describe("ZEN PQ — sign / verify / recover", function () {
  this.timeout(40 * 1000);

  let hybAlice, hybBob, pqAlice, pqBob, secpAlice;

  before(async function () {
    [hybAlice, hybBob, pqAlice, pqBob, secpAlice] = await Promise.all([
      ZEN.pair(null, { curve: "hybrid" }),
      ZEN.pair(null, { curve: "hybrid" }),
      ZEN.pair(null, { curve: "ml-dsa-65" }),
      ZEN.pair(null, { curve: "ml-dsa-65" }),
      ZEN.pair(),
    ]);
  });

  const cases = [null, true, false, 0, 1, "hello", { a: 1 }, [1, 2]];

  for (const [label, getPair] of [
    ["hybrid", () => hybAlice],
    ["ml-dsa-65", () => pqAlice],
  ]) {
    cases.forEach((val) => {
      it(`${label}: roundtrips ${JSON.stringify(val)}`, async function () {
        const pair = getPair();
        const sig = await ZEN.sign(val, pair);
        assert.ok(sig.startsWith(`zpq1/${label}/`));
        const outPub = await ZEN.verify(sig, pair.pub);
        const outPair = await ZEN.verify(sig, pair);
        const outId = await ZEN.verify(sig, pair.id);
        const outOmit = await ZEN.verify(sig);
        assert.deepStrictEqual(outPub, val);
        assert.deepStrictEqual(outPair, val);
        assert.deepStrictEqual(outId, val);
        assert.deepStrictEqual(outOmit, val);
      });
    });

    it(`${label}: ZEN.recover returns full pub and format:'id' returns 45-char id`, async function () {
      const pair = getPair();
      const sig = await ZEN.sign("recover-me", pair);
      const pub = await ZEN.recover(sig);
      const id = await ZEN.recover(sig, null, { format: "id" });
      assert.strictEqual(pub, pair.pub);
      assert.strictEqual(id, pair.id);
    });

    it(`${label}: embedPub:false verifies with pub but rejects recover / id-only / omitted`, async function () {
      const pair = getPair();
      const sig = await ZEN.sign("compact-no-pub", pair, null, { embedPub: false });
      const verified = await ZEN.verify(sig, pair.pub);
      assert.strictEqual(verified, "compact-no-pub");
      await assert.rejects(ZEN.recover(sig));
      await assert.rejects(ZEN.verify(sig, pair.id));
      await assert.rejects(ZEN.verify(sig));
    });
  }

  it("tampering message rejects verify and recover", async function () {
    const sig = await ZEN.sign("original", hybAlice);
    const sigOther = await ZEN.sign("tampered", hybAlice);
    const ci = sig.indexOf(":");
    const ciOther = sigOther.indexOf(":");
    const swapped = sig.slice(0, ci + 1) + sigOther.slice(ciOther + 1);
    await assert.rejects(ZEN.verify(swapped, hybAlice.pub), /Signature did not match/);
    await assert.rejects(ZEN.recover(swapped), /Signature did not match/);

    const malformed = sig.slice(0, ci + 1) + "tampered";
    await assert.rejects(ZEN.verify(malformed, hybAlice.pub));
    await assert.rejects(ZEN.recover(malformed));
  });

  it("hybrid: tampering ONLY secp256k1 component rejects verify and recover", async function () {
    const sig = await ZEN.sign("hybrid-both-required", hybAlice);
    const ci = sig.indexOf(":");
    const parts = sig.slice(0, ci).split("/");
    parts[2] = flipB62Char(parts[2][0]) + parts[2].slice(1);
    const tampered = parts.join("/") + sig.slice(ci);
    await assert.rejects(ZEN.verify(tampered, hybAlice.pub), /Signature did not match/);
    await assert.rejects(ZEN.recover(tampered), /Signature did not match/);
  });

  it("hybrid: tampering ONLY ML-DSA-65 component rejects verify and recover", async function () {
    const sig = await ZEN.sign("hybrid-both-required", hybAlice);
    const ci = sig.indexOf(":");
    const parts = sig.slice(0, ci).split("/");
    parts[3] = flipB64uChar(parts[3][0]) + parts[3].slice(1);
    const tampered = parts.join("/") + sig.slice(ci);
    await assert.rejects(ZEN.verify(tampered, hybAlice.pub), /Signature did not match/);
    await assert.rejects(ZEN.recover(tampered), /Signature did not match/);
  });

  it("rejects verifying with wrong pub, wrong id, or classical secp256k1 pub", async function () {
    const sig = await ZEN.sign("auth-check", hybAlice);
    await assert.rejects(ZEN.verify(sig, hybBob.pub), /Signature did not match/);
    await assert.rejects(ZEN.verify(sig, hybBob.id), /Signature did not match/);
    await assert.rejects(ZEN.verify(sig, secpAlice.pub), /Signature did not match/);
    await assert.rejects(ZEN.verify(sig, pqBob.pub), /Signature did not match/);
  });

  it("forging embedded pub in signature rejects recover", async function () {
    const sig = await ZEN.sign("forged-pub", hybAlice);
    const ci = sig.indexOf(":");
    const parts = sig.slice(0, ci).split("/");
    parts[4] = hybBob.pub;
    const forged = parts.join("/") + sig.slice(ci);
    await assert.rejects(ZEN.recover(forged), /Signature did not match/);
  });
});

describe("ZEN PQ — KEM (encapsulate / decapsulate) & encryption", function () {
  this.timeout(40 * 1000);

  let hybAlice, hybBob, pqAlice, pqBob;

  before(async function () {
    [hybAlice, hybBob, pqAlice, pqBob] = await Promise.all([
      ZEN.pair(null, { curve: "hybrid" }),
      ZEN.pair(null, { curve: "hybrid" }),
      ZEN.pair(null, { curve: "ml-dsa-65" }),
      ZEN.pair(null, { curve: "ml-dsa-65" }),
    ]);
  });

  for (const [label, getRecipient, getWrong] of [
    ["hybrid", () => hybBob, () => hybAlice],
    ["ml-dsa-65", () => pqBob, () => pqAlice],
  ]) {
    it(`${label}: encapsulate → decapsulate yields identical 44-char base62 secret`, async function () {
      const bob = getRecipient();
      const { secret: s1, capsule } = await ZEN.encapsulate(bob.pub);
      const s2 = await ZEN.decapsulate(capsule, bob);
      assert.strictEqual(s1, s2);
      assert.match(s1, /^[0-9A-Za-z]{44}$/);

      // Instance methods match static methods
      const zen = makeZen();
      const resInst = await zen.encapsulate(bob);
      const decInst = await zen.decapsulate(resInst.capsule, bob);
      assert.strictEqual(resInst.secret, decInst);
    });

    it(`${label}: two encapsulations produce distinct capsules & secrets (forward secrecy)`, async function () {
      const bob = getRecipient();
      const a = await ZEN.encapsulate(bob.pub);
      const b = await ZEN.encapsulate(bob.pub);
      assert.notStrictEqual(a.capsule, b.capsule);
      assert.notStrictEqual(a.secret, b.secret);
    });

    it(`${label}: wrong recipient derives different secret and fails AES-GCM decrypt`, async function () {
      const bob = getRecipient();
      const alice = getWrong();
      const { secret: sBob, capsule } = await ZEN.encapsulate(bob.pub);
      const sAlice = await ZEN.decapsulate(capsule, alice);
      assert.notStrictEqual(sAlice, sBob);

      const sealed = await ZEN.encrypt("top-secret-payload", bob.pub);
      assert.ok(sealed.startsWith("zenc1/"));
      const decBob = await ZEN.decrypt(sealed, bob);
      assert.strictEqual(decBob, "top-secret-payload");
      await assert.rejects(ZEN.decrypt(sealed, alice));
    });

    it(`${label}: tampered capsule rejects AES-GCM decryption`, async function () {
      const bob = getRecipient();
      const sealed = await ZEN.encrypt({ msg: "tamper-kem" }, bob.pub);
      const ci = sealed.indexOf(":");
      const parts = sealed.slice(0, ci).split("/");
      const last = parts.length - 1;
      parts[last] = flipB64uChar(parts[last][0]) + parts[last].slice(1);
      const tampered = parts.join("/") + sealed.slice(ci);
      await assert.rejects(ZEN.decrypt(tampered, bob));
    });

    it(`${label}: self-encryption and full encrypt → sign → verify → decrypt pipeline`, async function () {
      const bob = getRecipient();
      const alice = getWrong();

      const selfEnc = await ZEN.encrypt("self-note", bob);
      assert.strictEqual(await ZEN.decrypt(selfEnc, bob), "self-note");

      const sealed = await ZEN.encrypt({ hello: "pq-world", n: 42 }, bob.pub);
      const signed = await ZEN.sign(sealed, alice);
      const verified = await ZEN.verify(signed, alice.pub);
      assert.strictEqual(verified, sealed);
      const decrypted = await ZEN.decrypt(verified, bob);
      assert.deepStrictEqual(decrypted, { hello: "pq-world", n: 42 });
    });
  }

  it("hybrid: tampered ephemeral secp256k1 pubkey in capsule fails decryption", async function () {
    const sealed = await ZEN.encrypt("ephemeral-check", hybBob.pub);
    const ci = sealed.indexOf(":");
    const parts = sealed.slice(0, ci).split("/");
    // parts = ["zenc1", "zkem1", "hybrid", ephPub45, kemCt]
    parts[3] = flipB62Char(parts[3][0]) + parts[3].slice(1);
    const tampered = parts.join("/") + sealed.slice(ci);
    await assert.rejects(ZEN.decrypt(tampered, hybBob));
  });

  it("ZEN.secret works with hybrid keys (classical compat) and rejects pure ml-dsa-65", async function () {
    const s1 = await ZEN.secret(hybBob.pub, hybAlice);
    const s2 = await ZEN.secret(hybAlice.pub, hybBob);
    assert.strictEqual(s1, s2);
    assert.strictEqual(s1.length, 44);

    await assert.rejects(
      ZEN.secret(pqBob.pub, pqAlice),
      /ZEN\.encapsulate/,
    );
  });
});

describe("ZEN PQ — certificates, status & authenticated graph", function () {
  this.timeout(40 * 1000);

  it("ZEN.certify works with hybrid and ml-dsa-65 authorities", async function () {
    const hybAuth = await ZEN.pair(null, { curve: "hybrid" });
    const pqAuth = await ZEN.pair(null, { curve: "ml-dsa-65" });
    const bob = await ZEN.pair(null, { curve: "hybrid" });

    const cert1 = await ZEN.certify(bob.pub, "inbox", hybAuth);
    const v1 = await ZEN.verify(cert1, hybAuth.pub);
    const v1ById = await ZEN.verify(cert1, hybAuth.id);
    assert.strictEqual(v1.c, bob.pub);
    assert.strictEqual(v1.w, "inbox");
    assert.strictEqual(v1ById.c, bob.pub);

    const cert2 = await ZEN.certify(bob.id, "outbox", pqAuth);
    const v2 = await ZEN.verify(cert2, pqAuth.pub);
    assert.strictEqual(v2.c, bob.id);
    assert.strictEqual(v2.w, "outbox");
  });

  it("signStatus → ZEN.recover → ZEN.verify roundtrips with hybrid pair", async function () {
    const pair = await ZEN.pair(null, { curve: "hybrid" });
    const payload = buildStatus({ pub: pair.pub, port: 8420 });
    const str = await signStatus(payload, pair);
    const recovered = await ZEN.recover(str);
    assert.strictEqual(recovered, pair.pub);
    const verified = await ZEN.verify(str, recovered);
    const parsed = typeof verified === "string" ? JSON.parse(verified) : verified;
    assert.strictEqual(parsed.pub, pair.pub);
    assert.strictEqual(parsed.port, 8420);
  });

  it("authenticated graph put/get under ~id and ~pub", function (done) {
    const zen = makeZen();
    (async function () {
      const alice = await ZEN.pair(null, { curve: "hybrid" });
      await new Promise((resolve, reject) => {
        zen
          .get("~" + alice.id)
          .get("profile")
          .put(
            "pq-alice-id",
            (ack) => (ack && ack.err ? reject(new Error(ack.err)) : resolve()),
            { authenticator: alice },
          );
      });
      const val1 = await new Promise((resolve) => {
        zen.get("~" + alice.id).get("profile").once(resolve);
      });
      assert.strictEqual(val1, "pq-alice-id");

      await new Promise((resolve, reject) => {
        zen
          .get("~" + alice.pub)
          .get("bio")
          .put(
            "pq-alice-pub",
            (ack) => (ack && ack.err ? reject(new Error(ack.err)) : resolve()),
            { authenticator: alice },
          );
      });
      const val2 = await new Promise((resolve) => {
        zen.get("~" + alice.pub).get("bio").once(resolve);
      });
      assert.strictEqual(val2, "pq-alice-pub");
      done();
    })().catch(done);
  });

  it("shard intermediate & leaf put under ~/ using 45-char pair.id", function (done) {
    const zen = makeZen();
    (async function () {
      const alice = await ZEN.pair(null, { curve: "hybrid" });
      const firstSeg = alice.id.slice(0, 2);
      await new Promise((resolve, reject) => {
        zen
          .get("~")
          .get(firstSeg)
          .put(
            { "#": "~/" + firstSeg },
            (ack) => (ack && ack.err ? reject(new Error(ack.err)) : resolve()),
            { authenticator: alice },
          );
      });

      const chunks = alice.id.match(/.{1,2}/g) || [];
      const key = chunks.pop();
      const soul = "~/" + chunks.join("/");
      await new Promise((resolve, reject) => {
        zen
          .get(soul)
          .get(key)
          .put(
            { "#": "~" + alice.id },
            (ack) => (ack && ack.err ? reject(new Error(ack.err)) : resolve()),
            { authenticator: alice },
          );
      });
      done();
    })().catch(done);
  });

  it("rejects unauthorized write to ~alice.id signed by bob without certificate", function (done) {
    const zen = makeZen();
    (async function () {
      const alice = await ZEN.pair(null, { curve: "hybrid" });
      const bob = await ZEN.pair(null, { curve: "hybrid" });
      zen
        .get("~" + alice.id)
        .get("hacked")
        .put(
          "nope",
          (ack) => {
            assert.ok(ack && ack.err, "unauthorized write must be rejected");
            done();
          },
          { authenticator: bob },
        );
    })().catch(done);
  });
});
