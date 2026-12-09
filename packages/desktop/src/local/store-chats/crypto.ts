/**
 * Field encryption for the local chat store (docs/design/local-first-spike.md,
 * section 2). One random 32-byte data key; each record is sealed with
 * AES-256-GCM under a fresh nonce, and the additional data binds the record's
 * place (column, chat, position), so a ciphertext cannot be moved to another
 * row or column. Pure `node:crypto`: no Electron, loads in a worker.
 *
 * Record layout: 0x01 | nonce(12) | ciphertext | tag(16).
 *
 * A plain store (the default for new stores: chats are kept as readable text,
 * like Claude Code's and Codex's session files) uses PLAIN_KEY, which writes
 * 0x00 | text. A sealer opens both layouts, so a store that was encrypted
 * before keeps opening with its own key.
 */
import crypto from "node:crypto";

const VERSION = 1;
const PLAIN_VERSION = 0;

/** The data key of a plain store: no secret, records are written as text. */
export const PLAIN_KEY = Buffer.alloc(32);

export function seal(key: Buffer, plaintext: Buffer, aad: string): Buffer {
	const nonce = crypto.randomBytes(12);
	const cipher = crypto.createCipheriv("aes-256-gcm", key, nonce);
	cipher.setAAD(Buffer.from(aad));
	const body = Buffer.concat([cipher.update(plaintext), cipher.final()]);
	return Buffer.concat([
		Buffer.from([VERSION]),
		nonce,
		body,
		cipher.getAuthTag(),
	]);
}

/** Throws when the key, the record or the place is wrong (the GCM tag fails): never garbage. */
export function open(key: Buffer, record: Buffer, aad: string): Buffer {
	if (record.length < 1 + 12 + 16 || record[0] !== VERSION)
		throw new Error("Unknown record format.");
	const decipher = crypto.createDecipheriv(
		"aes-256-gcm",
		key,
		record.subarray(1, 13),
	);
	decipher.setAAD(Buffer.from(aad));
	decipher.setAuthTag(record.subarray(record.length - 16));
	return Buffer.concat([
		decipher.update(record.subarray(13, record.length - 16)),
		decipher.final(),
	]);
}

/** Sorted-key JSON: the same value always yields the same text (the server's jsonb reorders keys). */
export function canonicalJson(value: unknown): string {
	if (value === null || typeof value !== "object") {
		const text = JSON.stringify(value);
		return text === undefined ? "null" : text;
	}
	if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
	const object = value as Record<string, unknown>;
	return `{${Object.keys(object)
		.filter((key) => object[key] !== undefined)
		.sort()
		.map((key) => `${JSON.stringify(key)}:${canonicalJson(object[key])}`)
		.join(",")}}`;
}

/** What a chat's records are sealed and compared with, derived from the one data key. */
export class Sealer {
	private readonly hashKey: Buffer;
	constructor(private readonly dataKey: Buffer) {
		if (dataKey.length !== 32)
			throw new Error("The data key must be 32 bytes.");
		this.hashKey = Buffer.from(
			crypto.hkdfSync(
				"sha256",
				dataKey,
				Buffer.alloc(0),
				"ytimesy-content-hash-v1",
				32,
			),
		);
	}
	private get plain() {
		return this.dataKey.equals(PLAIN_KEY);
	}
	seal(text: string, aad: string) {
		if (this.plain)
			return Buffer.concat([
				Buffer.from([PLAIN_VERSION]),
				Buffer.from(text, "utf8"),
			]);
		return seal(this.dataKey, Buffer.from(text, "utf8"), aad);
	}
	open(record: Uint8Array, aad: string) {
		const bytes = Buffer.from(record);
		if (bytes[0] === PLAIN_VERSION) return bytes.subarray(1).toString("utf8");
		return open(this.dataKey, bytes, aad).toString("utf8");
	}
	/** Keyed hash of raw bytes (a blob's content address). */
	digest(bytes: Uint8Array): Buffer {
		return crypto.createHmac("sha256", this.hashKey).update(bytes).digest();
	}
	/** Keyed hash of a value's canonical JSON: equal content, equal hash; no dictionary check without the key. */
	hash(value: unknown): Buffer {
		return crypto
			.createHmac("sha256", this.hashKey)
			.update(canonicalJson(value))
			.digest();
	}
}

// ---- the recovery key ---------------------------------------------------------

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
function base32(buffer: Buffer) {
	let bits = 0;
	let value = 0;
	let out = "";
	for (const byte of buffer) {
		value = (value << 8) | byte;
		bits += 8;
		while (bits >= 5) {
			out += B32[(value >>> (bits - 5)) & 31];
			bits -= 5;
		}
	}
	if (bits) out += B32[(value << (5 - bits)) & 31];
	return out;
}
function unbase32(text: string) {
	let bits = 0;
	let value = 0;
	const out: number[] = [];
	for (const char of text) {
		const index = B32.indexOf(char);
		if (index < 0)
			throw new Error("The recovery key has a character that does not belong.");
		value = (value << 5) | index;
		bits += 5;
		if (bits >= 8) {
			out.push((value >>> (bits - 8)) & 255);
			bits -= 8;
		}
	}
	return Buffer.from(out);
}
const checksum = (key: Buffer) =>
	crypto.createHash("sha256").update(key).digest().subarray(0, 2);

/** `YTY1-` plus the 32 key bytes and a 2-byte checksum, base32, in groups of four. */
export function formatRecoveryKey(key: Buffer) {
	const text = base32(Buffer.concat([key, checksum(key)]));
	return `YTY1-${(text.match(/.{1,4}/g) ?? []).join("-")}`;
}

/** Throws on a typo (the checksum) or a wrong length. */
export function parseRecoveryKey(text: string): Buffer {
	const raw = unbase32(
		text
			.trim()
			.toUpperCase()
			.replace(/^YTY1-/, "")
			.replace(/[\s-]/g, ""),
	);
	if (raw.length < 34) throw new Error("The recovery key is too short.");
	const key = raw.subarray(0, 32);
	if (!checksum(key).equals(raw.subarray(32, 34)))
		throw new Error("The recovery key has a typo.");
	return key;
}
