// Interop: Worker (WebCrypto) seals -> Node opens, Node seals -> Worker opens, fixed vectors, tamper and context checks.
//   node scripts/spike-device-hub/sealed/test.mjs
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const node = require("./node.cjs");
const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "../../..");
const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "spike-sealed-"));
fs.copyFileSync(path.join(here, "worker.ts"), path.join(cwd, "worker.ts"));
fs.copyFileSync(
	path.join(here, "wrangler.jsonc"),
	path.join(cwd, "wrangler.jsonc"),
);
const PORT = 18789,
	BASE = `http://127.0.0.1:${PORT}`;
const wr = spawn(
	path.join(root, "node_modules/.bin/wrangler"),
	["dev", "--local", "--port", String(PORT), "--inspector-port", "18790"],
	{
		cwd,
		detached: true,
		env: { ...process.env, CI: "1", WRANGLER_SEND_METRICS: "false" },
	},
);
await new Promise((res, rej) => {
	let b = "";
	wr.stdout.on("data", (d) => {
		b += d;
		if (/Ready on/.test(b)) res();
	});
	wr.on("exit", () => rej(new Error("wrangler exited\n" + b)));
	setTimeout(() => rej(new Error("timeout " + b)), 60000);
});
const post = async (p, body) =>
	(
		await fetch(BASE + p, { method: "POST", body: JSON.stringify(body) })
	).json();
const out = { checks: {} };
const ok = (name, v, extra) => {
	out.checks[name] = v ? "pass" : "FAIL";
	if (extra !== undefined) out.checks[name + "_detail"] = extra;
};
try {
	const prim = await post("/primitives", {});
	ok(
		"workerd X25519 matches RFC 7748 vector",
		prim.x25519 === prim.x25519Expected,
	);
	ok(
		"workerd HKDF-SHA256 matches RFC 5869 A.1",
		prim.hkdf === prim.hkdfExpected,
	);
	const nodeX = crypto
		.diffieHellman({
			privateKey: crypto.createPrivateKey({
				key: {
					kty: "OKP",
					crv: "X25519",
					d: Buffer.from(
						"77076d0a7318a57d3c16c17251b26645df4c2f87ebc0992ab177fba51db92c2a",
						"hex",
					).toString("base64url"),
					x: Buffer.from(
						"8520f0098930a754748b7ddcb43ef75a0dbf3a0d26381af4eba4a98eaa9b4e6a",
						"hex",
					).toString("base64url"),
				},
				format: "jwk",
			}),
			publicKey: node.pubFromRaw(
				Buffer.from(
					"de9edb7d7b7dc1b4d35b61c2ece435373f8343c85b78674dadfc7e146f882b4f",
					"hex",
				),
			),
		})
		.toString("hex");
	ok("node X25519 matches RFC 7748 vector", nodeX === prim.x25519Expected);

	const rcpt = node.newKeypair();
	const ctx = "dev1|chat1|msg1";
	const msg = Buffer.from(
		JSON.stringify({
			text: "hello from the phone",
			attachments: [
				{ key: "obj/1", contentKey: crypto.randomBytes(32).toString("base64") },
			],
		}),
	);
	// Worker seals, Node opens
	const w = await post("/seal", {
		rcptX: rcpt.jwk.x,
		plaintext: msg.toString("base64"),
		context: ctx,
	});
	const opened = node.open(rcpt, Buffer.from(w.sealed, "base64"), ctx);
	ok("worker seals, node opens", opened.equals(msg), {
		workerSealMs: +w.ms.toFixed(2),
	});
	// Node seals, Worker opens
	const n = node.seal(rcpt.rawPub, msg, ctx);
	const r = await post("/open", {
		d: rcpt.jwk.d,
		x: rcpt.jwk.x,
		sealed: n.toString("base64"),
		context: ctx,
	});
	ok(
		"node seals, worker opens",
		r.plaintext && Buffer.from(r.plaintext, "base64").equals(msg),
	);
	// deterministic vector: same fixed ephemeral key and nonce -> identical bytes from both implementations
	const eph = node.newKeypair();
	const nonce = Buffer.alloc(12, 9);
	const a = node.seal(rcpt.rawPub, Buffer.from("vector"), "ctx", {
		jwk: eph.jwk,
		nonce,
	});
	const b = await post("/seal", {
		rcptX: rcpt.jwk.x,
		plaintext: Buffer.from("vector").toString("base64"),
		context: "ctx",
		ephD: eph.jwk.d,
		ephX: eph.jwk.x,
		nonce: nonce.toString("base64"),
	});
	ok(
		"fixed-input vector is byte-identical in node and workerd",
		a.toString("base64") === b.sealed,
	);
	out.vector = {
		recipientPublic: rcpt.jwk.x,
		ephemeralPrivate: eph.jwk.d,
		nonceHex: nonce.toString("hex"),
		plaintext: "vector",
		context: "ctx",
		sealedHex: a.toString("hex"),
	};
	// negative cases
	let threw = false;
	try {
		node.open(rcpt, Buffer.from(w.sealed, "base64"), "dev1|chat1|OTHER");
	} catch {
		threw = true;
	}
	ok("wrong context (row moved to another message) is refused", threw);
	const tam = Buffer.from(w.sealed, "base64");
	tam[60] ^= 1;
	threw = false;
	try {
		node.open(rcpt, tam, ctx);
	} catch {
		threw = true;
	}
	ok("flipped ciphertext bit is refused", threw);
	const other = node.newKeypair();
	threw = false;
	try {
		node.open(other, Buffer.from(w.sealed, "base64"), ctx);
	} catch {
		threw = true;
	}
	ok("another device's key cannot open it", threw);
	// sizes and speed
	out.sizes = {
		overheadBytes: 1 + 32 + 12 + 16,
		base64OverheadFactor: 1.333,
		example: {
			plaintext: msg.length,
			sealed: n.length,
			sealedBase64: n.toString("base64").length,
		},
	};
	const big = crypto.randomBytes(1024 * 1024);
	const t0 = performance.now();
	const sb = node.seal(rcpt.rawPub, big, ctx);
	const tSeal = performance.now() - t0;
	const t1 = performance.now();
	node.open(rcpt, sb, ctx);
	const tOpen = performance.now() - t1;
	out.speed = {
		node1MiBSealMs: +tSeal.toFixed(2),
		node1MiBOpenMs: +tOpen.toFixed(2),
	};
	const small = [];
	for (let i = 0; i < 50; i++) {
		const s = await post("/seal", {
			rcptX: rcpt.jwk.x,
			plaintext: msg.toString("base64"),
			context: ctx,
		});
		small.push(s.ms);
	}
	out.speed.workerdSealSmallMedianMs = small.sort((x, y) => x - y)[25];
	const bigW = await post("/seal", {
		rcptX: rcpt.jwk.x,
		plaintext: big.toString("base64"),
		context: ctx,
	});
	out.speed.workerdSeal1MiBMs_note_clock_is_coarse_in_workerd = bigW.ms;
} catch (e) {
	out.error = String(e.stack ?? e);
} finally {
	try {
		process.kill(-wr.pid, "SIGKILL");
	} catch {}
	console.log(JSON.stringify(out, null, 2));
	const bad = Object.values(out.checks).includes("FAIL") || out.error;
	process.exit(bad ? 1 : 0);
}
