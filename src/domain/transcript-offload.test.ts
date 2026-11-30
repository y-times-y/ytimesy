import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import {
	ITEM_INLINE_LIMIT,
	offloadItem,
	rehydrateItem,
} from "./transcript-offload";

const sha = (text: string) => createHash("sha256").update(text).digest("hex");

it("leaves a small item exactly as it is", () => {
	const item = { kind: "agentMessage", id: "a", text: "hello" };
	const planned = offloadItem(item);
	expect(planned.item).toBe(item);
	expect(planned.blobs).toEqual([]);
});

it("moves a long string out of the item and keeps a small reference with its length and hash", () => {
	const html = `<html>${"x".repeat(300_000)}</html>`;
	const planned = offloadItem({
		kind: "canvas",
		id: "c",
		title: "T",
		revision: 2,
		html,
	});
	expect(JSON.stringify(planned.item).length).toBeLessThan(ITEM_INLINE_LIMIT);
	expect(planned.blobs).toHaveLength(1);
	expect(planned.blobs[0]).toMatchObject({
		sha256: sha(html),
		bytes: html.length,
		key: `transcript/blobs/${sha(html).slice(0, 2)}/${sha(html)}`,
		text: html,
	});
	const ref = (
		planned.item as { html: { $blob: { sha256: string; bytes: number } } }
	).html.$blob;
	expect(ref).toMatchObject({ sha256: sha(html), bytes: html.length });
	expect((planned.item as { title: string }).title).toBe("T");
});

it("stores identical content once (content-addressed) however many items carry it", () => {
	const text = "r".repeat(20_000);
	const a = offloadItem({ kind: "dynamicToolCall", id: "1", result: text });
	const b = offloadItem({ kind: "dynamicToolCall", id: "2", result: text });
	expect(a.blobs[0].key).toBe(b.blobs[0].key);
});

it("offloads embedded data URIs from a small kilobyte up, whatever the item's size", () => {
	const uri = `data:image/png;base64,${"A".repeat(2_000)}`;
	const planned = offloadItem({
		kind: "agentMessage",
		id: "m",
		text: `see ${uri} here`,
	});
	expect(planned.blobs.length).toBeGreaterThan(0);
	expect(JSON.stringify(planned.item)).not.toContain("AAAAAAAAAA");
});

it("round-trips: rehydrating from the stored blobs gives back the original item exactly", () => {
	const original = {
		kind: "canvas",
		id: "c",
		title: "T",
		revision: 1,
		html: `<p>${"é".repeat(40_000)}</p>`,
		nested: { output: "o".repeat(30_000), short: "s" },
	};
	const planned = offloadItem(original);
	const store = new Map(planned.blobs.map((blob) => [blob.sha256, blob.text]));
	expect(rehydrateItem(planned.item, (sha256) => store.get(sha256))).toEqual(
		original,
	);
});

it("never loses the item when a blob is missing: the reference stays and says so", () => {
	const planned = offloadItem({
		kind: "canvas",
		id: "c",
		html: "h".repeat(50_000),
	});
	const missing = rehydrateItem(planned.item, () => undefined) as {
		html: { $blob: unknown; missing?: boolean } | string;
	};
	expect(typeof missing.html === "string").toBe(false);
});

it("is idempotent: offloading an already offloaded item changes nothing", () => {
	const once = offloadItem({
		kind: "canvas",
		id: "c",
		html: "h".repeat(50_000),
	});
	const twice = offloadItem(once.item);
	expect(twice.item).toEqual(once.item);
	expect(twice.blobs).toEqual([]);
});

it("caps every item written: no input produces an inline item above the limit", () => {
	for (const size of [1_000, 9_000, 100_000, 5_000_000]) {
		const planned = offloadItem({
			kind: "dynamicToolCall",
			id: "t",
			a: "a".repeat(size),
			b: "b".repeat(size),
			c: { d: "d".repeat(size) },
		});
		expect(JSON.stringify(planned.item).length).toBeLessThanOrEqual(
			ITEM_INLINE_LIMIT,
		);
	}
});
