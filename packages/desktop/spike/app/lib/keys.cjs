// Data-key lifecycle: random 32-byte data key; wrapped by the OS keychain
// (Electron safeStorage, passed in as wrap/unwrap) AND by a recovery key the
// person saves once. Either one opens the store; losing both loses history.
"use strict";
const crypto = require("node:crypto");
const { seal, open } = require("./store.cjs");

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function b32(buf) { let bits = 0, v = 0, o = ""; for (const b of buf) { v = (v << 8) | b; bits += 8; while (bits >= 5) { o += B32[(v >>> (bits - 5)) & 31]; bits -= 5; } } if (bits) o += B32[(v << (5 - bits)) & 31]; return o; }
function unb32(s) { let bits = 0, v = 0; const out = []; for (const c of s) { const i = B32.indexOf(c); if (i < 0) throw new Error("bad character"); v = (v << 5) | i; bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; } } return Buffer.from(out); }

/** "YTY1-XXXX-XXXX-..." : 32 key bytes + 2 check bytes, base32, grouped in 4s (60 chars). */
function formatRecoveryKey(key) {
	const check = crypto.createHash("sha256").update(key).digest().subarray(0, 2);
	const s = b32(Buffer.concat([key, check]));
	return "YTY1-" + s.match(/.{1,4}/g).join("-");
}
function parseRecoveryKey(text) {
	const s = text.trim().toUpperCase().replace(/^YTY1-/, "").replace(/[\s-]/g, "");
	const raw = unb32(s);
	const key = raw.subarray(0, 32), check = raw.subarray(32, 34);
	if (!crypto.createHash("sha256").update(key).digest().subarray(0, 2).equals(check)) throw new Error("recovery key has a typo");
	return key;
}

/** Creates the key material. Returns {dataKey, keychainBlob, recoveryWrap, recoveryKeyText, keyCheck}. */
function create(wrapWithKeychain) {
	const dataKey = crypto.randomBytes(32);
	const recoveryKey = crypto.randomBytes(32);
	return {
		dataKey,
		keychainBlob: wrapWithKeychain(dataKey),
		recoveryWrap: seal(recoveryKey, dataKey, "recovery-wrap"),
		keyCheck: seal(dataKey, Buffer.from("ytimesy-key-check"), "key-check"),
		recoveryKeyText: formatRecoveryKey(recoveryKey),
	};
}
function unlockWithKeychain(keychainBlob, unwrapWithKeychain) { return unwrapWithKeychain(keychainBlob); }
function unlockWithRecovery(recoveryWrap, text) { return open(parseRecoveryKey(text), recoveryWrap, "recovery-wrap"); }
function verify(dataKey, keyCheck) { return open(dataKey, keyCheck, "key-check").toString() === "ytimesy-key-check"; }

module.exports = { create, unlockWithKeychain, unlockWithRecovery, verify, formatRecoveryKey, parseRecoveryKey };
