/**
 * The sealed box the transit queue uses (docs/design/local-first-chats.md
 * 3.6, spike section 5): X25519 + HKDF-SHA256 + AES-256-GCM, WebCrypto only,
 * so the same code seals in a Worker and opens in the desktop app's Node.
 *
 * Format: `0x01 | epk(32) | nonce(12) | AES-256-GCM(plaintext) | tag(16)`
 * (61 bytes of overhead).
 * key  = HKDF-SHA256(ikm = X25519(ephemeral, recipient), salt = epk || recipient public, info = "ytimesy-sealed-v1")
 * aad  = 0x01 | epk | context, where the context binds device, chat and
 *        message ids, so a row copied to another message fails to open.
 *
 * The sender never keeps the ephemeral key: only the recipient's private key
 * opens a box.
 */
const INFO = new TextEncoder().encode("ytimesy-sealed-v1");
const VERSION = 1;
const NONCE_BYTES = 12;
const KEY_BYTES = 32;
const HEADER_BYTES = 1 + KEY_BYTES + NONCE_BYTES;
export const SEALED_OVERHEAD_BYTES = HEADER_BYTES + 16;

export function toBase64Url(bytes: Uint8Array) {
	let text = "";
	for (let index = 0; index < bytes.length; index += 8192)
		text += String.fromCharCode(...bytes.subarray(index, index + 8192));
	return btoa(text)
		.replaceAll("+", "-")
		.replaceAll("/", "_")
		.replace(/=+$/, "");
}

export function fromBase64Url(text: string) {
	if (!/^[A-Za-z0-9_-]*$/.test(text)) throw new Error("Not base64url.");
	const padded = text.replaceAll("-", "+").replaceAll("_", "/");
	return Uint8Array.from(
		atob(padded + "=".repeat((4 - (padded.length % 4)) % 4)),
		(character) => character.charCodeAt(0),
	);
}

/** What binds a sealed row to its device, chat and message. */
export function sealedContext(
	deviceId: string,
	chatId: string,
	messageId: string,
) {
	return new TextEncoder().encode(`${deviceId}|${chatId}|${messageId}`);
}

/** A computer's sealing keypair: the public half is published, the private half stays in its keychain-wrapped file. */
export type SealingKey = {
	/** 32 raw bytes, base64url: what the server stores in `local_device.public_key`. */
	readonly publicKey: string;
	/** JWK parts of the private key (`d`, `x`), base64url. */
	readonly private: { readonly d: string; readonly x: string };
};

export async function generateSealingKey(): Promise<SealingKey> {
	const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
		"deriveBits",
	])) as CryptoKeyPair;
	const jwk = (await crypto.subtle.exportKey(
		"jwk",
		pair.privateKey,
	)) as JsonWebKey;
	if (!jwk.d || !jwk.x) throw new Error("Key export failed.");
	return { publicKey: jwk.x, private: { d: jwk.d, x: jwk.x } };
}

/** Whether a published public key is well formed (32 bytes, base64url). */
export function validPublicKey(value: unknown): value is string {
	if (typeof value !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(value))
		return false;
	try {
		return fromBase64Url(value).length === KEY_BYTES;
	} catch {
		return false;
	}
}

async function aesKey(
	shared: ArrayBuffer,
	ephemeralPublic: Uint8Array,
	recipientPublic: Uint8Array,
) {
	const salt = new Uint8Array(KEY_BYTES * 2);
	salt.set(ephemeralPublic, 0);
	salt.set(recipientPublic, KEY_BYTES);
	const material = await crypto.subtle.importKey("raw", shared, "HKDF", false, [
		"deriveKey",
	]);
	return crypto.subtle.deriveKey(
		{ name: "HKDF", hash: "SHA-256", salt, info: INFO },
		material,
		{ name: "AES-GCM", length: 256 },
		false,
		["encrypt", "decrypt"],
	);
}

function additionalData(ephemeralPublic: Uint8Array, context: Uint8Array) {
	const data = new Uint8Array(1 + KEY_BYTES + context.length);
	data[0] = VERSION;
	data.set(ephemeralPublic, 1);
	data.set(context, 1 + KEY_BYTES);
	return data;
}

/**
 * Seals `plaintext` to a recipient's public key. `fixed` (tests only) pins
 * the ephemeral key and the nonce, which makes the output reproducible for the
 * cross-implementation vectors.
 */
export async function sealToPublicKey(
	recipientPublicKey: string,
	plaintext: Uint8Array,
	context: Uint8Array,
	fixed?: {
		readonly ephemeral: { readonly d: string; readonly x: string };
		readonly nonce: Uint8Array;
	},
) {
	const recipientRaw = fromBase64Url(recipientPublicKey);
	if (recipientRaw.length !== KEY_BYTES)
		throw new Error("Recipient key is not 32 bytes.");
	let ephemeralPublic: Uint8Array;
	let ephemeralPrivate: CryptoKey;
	if (fixed) {
		ephemeralPublic = fromBase64Url(fixed.ephemeral.x);
		ephemeralPrivate = await crypto.subtle.importKey(
			"jwk",
			{ kty: "OKP", crv: "X25519", ...fixed.ephemeral },
			{ name: "X25519" },
			false,
			["deriveBits"],
		);
	} else {
		const pair = (await crypto.subtle.generateKey({ name: "X25519" }, true, [
			"deriveBits",
		])) as CryptoKeyPair;
		ephemeralPublic = new Uint8Array(
			(await crypto.subtle.exportKey("raw", pair.publicKey)) as ArrayBuffer,
		);
		ephemeralPrivate = pair.privateKey;
	}
	const recipient = await crypto.subtle.importKey(
		"raw",
		recipientRaw,
		{ name: "X25519" },
		false,
		[],
	);
	const shared = await crypto.subtle.deriveBits(
		{ name: "X25519", public: recipient },
		ephemeralPrivate,
		256,
	);
	const key = await aesKey(shared, ephemeralPublic, recipientRaw);
	const nonce =
		fixed?.nonce ?? crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
	const encrypted = new Uint8Array(
		await crypto.subtle.encrypt(
			{
				name: "AES-GCM",
				iv: nonce as Uint8Array<ArrayBuffer>,
				additionalData: additionalData(ephemeralPublic, context),
			},
			key,
			plaintext as Uint8Array<ArrayBuffer>,
		),
	);
	const sealed = new Uint8Array(HEADER_BYTES + encrypted.length);
	sealed[0] = VERSION;
	sealed.set(ephemeralPublic, 1);
	sealed.set(nonce, 1 + KEY_BYTES);
	sealed.set(encrypted, HEADER_BYTES);
	return sealed;
}

/** Opens a sealed box with the recipient's private key; throws on a wrong key, context or any changed bit. */
export async function openSealed(
	recipient: SealingKey["private"],
	sealed: Uint8Array,
	context: Uint8Array,
) {
	if (sealed.length < SEALED_OVERHEAD_BYTES || sealed[0] !== VERSION)
		throw new Error("Not a sealed box.");
	const ephemeralPublic = sealed.slice(1, 1 + KEY_BYTES);
	const nonce = sealed.slice(1 + KEY_BYTES, HEADER_BYTES);
	const ciphertext = sealed.slice(HEADER_BYTES);
	const privateKey = await crypto.subtle.importKey(
		"jwk",
		{ kty: "OKP", crv: "X25519", ...recipient },
		{ name: "X25519" },
		false,
		["deriveBits"],
	);
	const peer = await crypto.subtle.importKey(
		"raw",
		ephemeralPublic,
		{ name: "X25519" },
		false,
		[],
	);
	const shared = await crypto.subtle.deriveBits(
		{ name: "X25519", public: peer },
		privateKey,
		256,
	);
	const key = await aesKey(shared, ephemeralPublic, fromBase64Url(recipient.x));
	return new Uint8Array(
		await crypto.subtle.decrypt(
			{
				name: "AES-GCM",
				iv: nonce as Uint8Array<ArrayBuffer>,
				additionalData: additionalData(ephemeralPublic, context),
			},
			key,
			ciphertext,
		),
	);
}
