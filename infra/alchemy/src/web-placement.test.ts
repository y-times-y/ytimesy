import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { WEB_PLACEMENT } from "./web-placement.ts";

// Smart placement ran the production web Worker in Singapore (cf-placement:
// remote-SIN on every server function, 2026-11-29) while its database is in
// us-east-2: each query was a ~220 ms round trip.
test("the web Worker runs next to its stage's database, never where smart placement guesses", () => {
	assert.deepEqual(WEB_PLACEMENT.production, { mode: "targeted", region: "aws:us-east-2" });
	assert.deepEqual(WEB_PLACEMENT.development, { mode: "targeted", region: "aws:us-west-2" });
});

test("wrangler.web.jsonc names the same regions", () => {
	const text = readFileSync(join(import.meta.dirname, "..", "..", "..", "wrangler.web.jsonc"), "utf8");
	assert.ok(!text.includes('"mode": "smart"'));
	assert.ok(text.includes('"placement": { "mode": "targeted", "region": "aws:us-west-2" }'));
	assert.ok(text.includes('"placement": { "mode": "targeted", "region": "aws:us-east-2" }'));
});
