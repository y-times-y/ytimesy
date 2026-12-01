import { expect, it } from "vitest";
import { endpoint } from "./http";

it("answers 304 to an unchanged read and the body to a changed one", async () => {
	const url = "https://app.test/api/x";
	const first = await endpoint(async () => ({ a: [1, 2] }), new Request(url));
	const etag = first.headers.get("etag") ?? "";
	expect(etag).toMatch(/^W\/"[0-9a-f]{20}"$/);
	expect(await first.json()).toEqual({ a: [1, 2] });
	const again = await endpoint(
		async () => ({ a: [1, 2] }),
		new Request(url, { headers: { "if-none-match": etag } }),
	);
	expect(again.status).toBe(304);
	const changed = await endpoint(
		async () => ({ a: [1, 3] }),
		new Request(url, { headers: { "if-none-match": etag } }),
	);
	expect(changed.status).toBe(200);
});
