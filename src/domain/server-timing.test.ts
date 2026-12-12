import { describe, expect, it } from "vitest";
import { createServerTiming, withServerTiming } from "./server-timing";

describe("server timing", () => {
	it("names each hop with its duration, rounded to a tenth of a millisecond", async () => {
		let clock = 0;
		const timing = createServerTiming(() => clock);
		await timing.time("auth", async () => {
			clock += 3.24159;
		});
		timing.add("edge", 40.06);
		expect(timing.header()).toBe("auth;dur=3.2, edge;dur=40.1");
	});

	it("adds up a hop measured more than once", async () => {
		let clock = 0;
		const timing = createServerTiming(() => clock);
		for (const step of [2, 3])
			await timing.time("db", async () => {
				clock += step;
			});
		expect(timing.header()).toBe("db;dur=5");
	});

	it("still records a hop whose work fails", async () => {
		let clock = 0;
		const timing = createServerTiming(() => clock);
		await expect(
			timing.time("db", async () => {
				clock += 7;
				throw new Error("down");
			}),
		).rejects.toThrow("down");
		expect(timing.header()).toBe("db;dur=7");
	});

	it("keeps only token names, so nothing else ever reaches the header", () => {
		const timing = createServerTiming(() => 0);
		timing.add("chat a1b2 title", 3);
		timing.add("ok-name_1", 1);
		expect(timing.header()).toBe("ok-name_1;dur=1");
	});

	it("puts the header on a response, after an upstream hop's own entries renamed with a prefix", async () => {
		const timing = createServerTiming(() => 0);
		timing.add("auth", 2);
		const upstream = "verify;dur=1, hub;dur=4.5, bad entry";
		const response = withServerTiming(
			new Response("x", { headers: { "content-type": "text/plain" } }),
			timing,
			{ upstream, prefix: "edge-" },
		);
		expect(response.headers.get("server-timing")).toBe(
			"auth;dur=2, edge-verify;dur=1, edge-hub;dur=4.5",
		);
		expect(response.headers.get("content-type")).toBe("text/plain");
		expect(await response.text()).toBe("x");
	});

	it("works on a response whose headers cannot be changed (a fetched one)", () => {
		const timing = createServerTiming(() => 0);
		timing.add("hub", 1);
		const frozen = Response.redirect("https://example.com/", 302);
		const response = withServerTiming(frozen, timing);
		expect(response.status).toBe(302);
		expect(response.headers.get("server-timing")).toBe("hub;dur=1");
	});
});
