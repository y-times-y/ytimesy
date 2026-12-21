// The computer's side (Electron main / runner): node:crypto only.
"use strict";
const crypto = require("node:crypto");
const INFO = Buffer.from("ytimesy-sealed-v1");

function newKeypair() {
	const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
	const jwk = privateKey.export({ format: "jwk" });
	return {
		privateKey,
		publicKey,
		jwk,
		rawPub: Buffer.from(jwk.x, "base64url"),
	};
}
const pubFromRaw = (raw) =>
	crypto.createPublicKey({
		key: {
			kty: "OKP",
			crv: "X25519",
			x: Buffer.from(raw).toString("base64url"),
		},
		format: "jwk",
	});
const privFromJwk = (jwk) =>
	crypto.createPrivateKey({
		key: { kty: "OKP", crv: "X25519", d: jwk.d, x: jwk.x },
		format: "jwk",
	});
const key = (shared, epk, rcptPub) =>
	Buffer.from(
		crypto.hkdfSync("sha256", shared, Buffer.concat([epk, rcptPub]), INFO, 32),
	);
const header = (epk, ctx) =>
	Buffer.concat([Buffer.from([1]), epk, Buffer.from(ctx)]);

function seal(rcptRawPub, plaintext, context, fixed) {
	const eph = fixed
		? {
				privateKey: privFromJwk(fixed.jwk),
				rawPub: Buffer.from(fixed.jwk.x, "base64url"),
			}
		: newKeypair();
	const shared = crypto.diffieHellman({
		privateKey: eph.privateKey,
		publicKey: pubFromRaw(rcptRawPub),
	});
	const nonce = fixed?.nonce ?? crypto.randomBytes(12);
	const c = crypto.createCipheriv(
		"aes-256-gcm",
		key(shared, eph.rawPub, Buffer.from(rcptRawPub)),
		nonce,
	);
	c.setAAD(header(eph.rawPub, context));
	const ct = Buffer.concat([c.update(plaintext), c.final(), c.getAuthTag()]);
	return Buffer.concat([Buffer.from([1]), eph.rawPub, nonce, ct]);
}
function open(rcpt, sealed, context) {
	if (sealed[0] !== 1) throw new Error("version");
	const epk = sealed.subarray(1, 33),
		nonce = sealed.subarray(33, 45),
		ct = sealed.subarray(45);
	const shared = crypto.diffieHellman({
		privateKey: privFromJwk(rcpt.jwk),
		publicKey: pubFromRaw(epk),
	});
	const d = crypto.createDecipheriv(
		"aes-256-gcm",
		key(shared, epk, rcpt.rawPub),
		nonce,
	);
	d.setAAD(header(epk, context));
	d.setAuthTag(ct.subarray(ct.length - 16));
	return Buffer.concat([d.update(ct.subarray(0, ct.length - 16)), d.final()]);
}
module.exports = { seal, open, newKeypair, privFromJwk, pubFromRaw };
