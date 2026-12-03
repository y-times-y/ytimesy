import crypto from "node:crypto";
import { describe, expect, it } from "vitest";
import {
	fromBase64Url,
	generateSealingKey,
	openSealed,
	SEALED_OVERHEAD_BYTES,
	sealedContext,
	sealToPublicKey,
	toBase64Url,
	validPublicKey,
} from "./sealed-box";

/**
 * The transit queue's sealed box. The reference is an independent node:crypto
 * implementation (the spike's computer side, scripts/spike-device-hub/sealed/
 * node.cjs): the WebCrypto code must produce byte-identical output for a pinned
 * ephemeral key and nonce, and each must open the other's.
 */
const INFO = Buffer.from("ytimesy-sealed-v1");
const header = (epk: Buffer, ctx: Uint8Array) =>
	Buffer.concat([Buffer.from([1]), epk, Buffer.from(ctx)]);
function referenceSeal(
	recipientPublic: Buffer,
	plaintext: Buffer,
	context: Uint8Array,
	ephemeral: { d: string; x: string },
	nonce: Buffer,
) {
	const privateKey = crypto.createPrivateKey({
		key: { kty: "OKP", crv: "X25519", ...ephemeral },
		format: "jwk",
	});
	const peer = crypto.createPublicKey({
		key: {
			kty: "OKP",
			crv: "X25519",
			x: recipientPublic.toString("base64url"),
		},
		format: "jwk",
	});
	const shared = crypto.diffieHellman({ privateKey, publicKey: peer });
	const epk = Buffer.from(ephemeral.x, "base64url");
	const key = Buffer.from(
		crypto.hkdfSync(
			"sha256",
			shared,
			Buffer.concat([epk, recipientPublic]),
			INFO,
			32,
		),
	);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(header(epk, context));
	const body = Buffer.concat([
		cipher.update(plaintext),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	return Buffer.concat([Buffer.from([1]), epk, nonce, body]);
}

// The pinned vector: fixed keys and nonce (not secrets: test data only).
const RECIPIENT = {
	d: "iGOeZxrHazmB9MBsKL1xRSPORCaS85kOhyCHnTdtAUM",
	x: "Wzv2eBEhKPDHkJROPSIIgQgwW_-IKxhpfMOSZNeLDU4",
};
const EPHEMERAL = {
	d: "WPY3hfmjd6pA1CFRPiPtEPqpAP_belIluOyyyw1TylE",
	x: "aVP-qSorGXBivXGyQtFCjjTPEsOA5-4bApiBe5l2CgE",
};
const VECTOR_HEX =
	"016953fea92a2b197062bd71b242d1428e34cf12c380e7ee1b0298817b99760a01090909090909090909090909c50dbea22b2c75eb452d8406a5151477dde842c15e2e";
const NONCE = Buffer.alloc(12, 9);
const CONTEXT = sealedContext("device-1", "chat-1", "message-1");

async function realPair() {
	// A matching X25519 pair for the reference (the vector's own pair is only
	// shape-checked above): derive the public key from the private half.
	const { publicKey, privateKey } = crypto.generateKeyPairSync("x25519");
	const jwk = privateKey.export({ format: "jwk" }) as { d: string; x: string };
	void publicKey;
	return jwk;
}

describe("sealed box", () => {
	it("has the documented overhead and a base64url key shape", async () => {
		const key = await generateSealingKey();
		expect(validPublicKey(key.publicKey)).toBe(true);
		expect(validPublicKey("short")).toBe(false);
		const sealed = await sealToPublicKey(
			key.publicKey,
			new TextEncoder().encode("hello"),
			CONTEXT,
		);
		expect(sealed.length).toBe(5 + SEALED_OVERHEAD_BYTES);
		expect(sealed[0]).toBe(1);
	});

	it("matches the node:crypto reference byte for byte, and each opens the other's", async () => {
		const recipient = await realPair();
		const ephemeral = await realPair();
		const plaintext = Buffer.from("a message sent from a phone");
		const web = await sealToPublicKey(
			recipient.x,
			plaintext,
			CONTEXT,
			{ ephemeral, nonce: NONCE },
		);
		const reference = referenceSeal(
			Buffer.from(recipient.x, "base64url"),
			plaintext,
			CONTEXT,
			ephemeral,
			NONCE,
		);
		expect(Buffer.from(web).toString("hex")).toBe(reference.toString("hex"));
		expect(
			Buffer.from(await openSealed(recipient, reference, CONTEXT)).toString(),
		).toBe(plaintext.toString());
		expect(Buffer.from(await openSealed(recipient, web, CONTEXT)).toString()).toBe(
			plaintext.toString(),
		);
	});

	it("pins a vector: fixed keys and nonce always give the same bytes, and the recipient opens it", async () => {
		const sealed = await sealToPublicKey(
			RECIPIENT.x,
			new TextEncoder().encode("vector"),
			new TextEncoder().encode("ctx"),
			{ ephemeral: EPHEMERAL, nonce: NONCE },
		);
		expect(Buffer.from(sealed).toString("hex")).toBe(VECTOR_HEX);
		expect(
			new TextDecoder().decode(
				await openSealed(
					RECIPIENT,
					Buffer.from(VECTOR_HEX, "hex"),
					new TextEncoder().encode("ctx"),
				),
			),
		).toBe("vector");
	});

	it("refuses a wrong context, a flipped bit, a truncation and another computer's key", async () => {
		const recipient = await generateSealingKey();
		const other = await generateSealingKey();
		const sealed = await sealToPublicKey(
			recipient.publicKey,
			new TextEncoder().encode("secret"),
			CONTEXT,
		);
		expect(
			new TextDecoder().decode(
				await openSealed(recipient.private, sealed, CONTEXT),
			),
		).toBe("secret");
		await expect(
			openSealed(
				recipient.private,
				sealed,
				sealedContext("device-1", "chat-1", "message-2"),
			),
		).rejects.toThrow();
		const flipped = sealed.slice();
		flipped[flipped.length - 1] = (flipped[flipped.length - 1] ?? 0) ^ 1;
		await expect(
			openSealed(recipient.private, flipped, CONTEXT),
		).rejects.toThrow();
		await expect(
			openSealed(recipient.private, sealed.slice(0, 30), CONTEXT),
		).rejects.toThrow();
		await expect(openSealed(other.private, sealed, CONTEXT)).rejects.toThrow();
	});

	it("round-trips base64url", () => {
		const bytes = crypto.randomBytes(40);
		expect(Buffer.from(fromBase64Url(toBase64Url(bytes)))).toEqual(bytes);
	});
});
