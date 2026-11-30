import { createHash } from "node:crypto";

/**
 * The single place that decides what stays inside a transcript item
 * (docs/transcript-storage.md). Every long string (a canvas's HTML, a tool's
 * output, a command's output, a pasted file, an embedded data: image) goes to
 * a content-addressed blob store (R2, immutable, deduplicated by its SHA-256);
 * the item keeps a small reference `{ $blob: { sha256, bytes } }` where the
 * string was. The item written to the database is therefore at most
 * ITEM_INLINE_LIMIT bytes whatever the feature that made it, so a write's
 * cost depends on the data's structure, not its payload.
 */

/** The most JSON bytes an item keeps inline. */
export const ITEM_INLINE_LIMIT = 8_192;
/** A string longer than this leaves the item (when the item is over the limit). */
const STRING_INLINE_LIMIT = 1_024;
/** An embedded data: URI longer than this leaves the item whatever its size. */
const DATA_URI_LIMIT = 1_024;

export type BlobRef = { $blob: { sha256: string; bytes: number } };
export type OffloadedBlob = {
	readonly sha256: string;
	readonly bytes: number;
	readonly key: string;
	readonly text: string;
};

export const blobKey = (sha256: string) =>
	`transcript/blobs/${sha256.slice(0, 2)}/${sha256}`;

const isBlobRef = (value: unknown): value is BlobRef =>
	typeof value === "object" &&
	value !== null &&
	"$blob" in value &&
	typeof (value as BlobRef).$blob?.sha256 === "string";

const sha256 = (text: string) =>
	createHash("sha256").update(text).digest("hex");

const DATA_URI = /data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=]{1024,}/gi;

function offloadString(
	text: string,
	blobs: Map<string, OffloadedBlob>,
): BlobRef {
	const hash = sha256(text);
	blobs.set(hash, {
		sha256: hash,
		bytes: text.length,
		key: blobKey(hash),
		text,
	});
	return { $blob: { sha256: hash, bytes: text.length } };
}

/** The same value with every string over `limit` replaced by a reference. */
function walk(
	value: unknown,
	limit: number,
	blobs: Map<string, OffloadedBlob>,
): unknown {
	if (typeof value === "string") {
		if (value.length > limit) return offloadString(value, blobs);
		// A data: URI inside a shorter string leaves it whatever the item's size.
		if (DATA_URI.test(value)) {
			DATA_URI.lastIndex = 0;
			return offloadString(value, blobs);
		}
		DATA_URI.lastIndex = 0;
		return value;
	}
	if (Array.isArray(value))
		return value.map((entry) => walk(entry, limit, blobs));
	if (value && typeof value === "object" && !isBlobRef(value))
		return Object.fromEntries(
			Object.entries(value).map(([key, entry]) => [
				key,
				walk(entry, limit, blobs),
			]),
		);
	return value;
}

/**
 * The item as it is stored, and the blobs to store first. An item with no
 * long string and no embedded image is returned as is (same object), so the
 * common case costs one serialization.
 */
export function offloadItem<T>(item: T): { item: T; blobs: OffloadedBlob[] } {
	const blobs = new Map<string, OffloadedBlob>();
	let current: unknown = item;
	// First the data URIs, then the longest strings until the item fits.
	const fits = () => JSON.stringify(current).length <= ITEM_INLINE_LIMIT;
	const hasImage = DATA_URI.test(JSON.stringify(current));
	DATA_URI.lastIndex = 0;
	if (fits() && !hasImage) return { item, blobs: [] };
	for (const limit of [STRING_INLINE_LIMIT, 256, 64, 16]) {
		current = walk(item, limit, blobs);
		if (fits()) break;
	}
	return { item: current as T, blobs: [...blobs.values()] };
}

/** The original item: references replaced by their strings (a missing blob keeps its reference). */
export function rehydrateItem<T>(
	item: T,
	read: (sha256: string) => string | undefined,
): T {
	const restore = (value: unknown): unknown => {
		if (isBlobRef(value)) return read(value.$blob.sha256) ?? value;
		if (Array.isArray(value)) return value.map(restore);
		if (value && typeof value === "object")
			return Object.fromEntries(
				Object.entries(value).map(([k, v]) => [k, restore(v)]),
			);
		return value;
	};
	return restore(item) as T;
}
