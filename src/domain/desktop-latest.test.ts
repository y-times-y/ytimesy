import { describe, expect, it, vi } from "vitest";
import {
	feedVersion,
	latestDesktopResolver,
	macDmgUrl,
} from "./desktop-latest";

const FEED = `version: 0.3.0-beta.4
files:
  - url: https://github.com/y-times-y/ytimesy/releases/download/desktop-v0.3.0-beta.4/ytimesy-0.3.0-beta.4-mac-universal.zip
    sha512: abc
path: x
releaseDate: '2026-12-11T00:00:00.000Z'
`;

describe("the newest desktop version, read from the update feed", () => {
	it("reads the version line of the feed file", () => {
		expect(feedVersion(FEED)).toBe("0.3.0-beta.4");
		expect(feedVersion("version: '1.2.3'\n")).toBe("1.2.3");
	});

	it("refuses anything that is not a plain version (it goes into a URL)", () => {
		expect(feedVersion("version: ../../evil\n")).toBeNull();
		expect(feedVersion("version: 1.2.3/x?y\n")).toBeNull();
		expect(feedVersion("nothing here")).toBeNull();
		expect(feedVersion("")).toBeNull();
	});

	it("names the installer of a version on this repository's releases", () => {
		expect(macDmgUrl("0.3.0-beta.4")).toBe(
			"https://github.com/y-times-y/ytimesy/releases/download/desktop-v0.3.0-beta.4/ytimesy-0.3.0-beta.4-mac-universal.dmg",
		);
	});
});

describe("resolving the newest version", () => {
	const ok = (text: string) =>
		vi.fn(async () => new Response(text, { status: 200 }));

	it("asks the feed, and keeps the answer for five minutes", async () => {
		let now = 0;
		const fetch = ok(FEED);
		const latest = latestDesktopResolver({
			fetch,
			now: () => now,
			fallback: "0.2.0",
		});
		expect(await latest()).toBe("0.3.0-beta.4");
		now = 4 * 60_000;
		expect(await latest()).toBe("0.3.0-beta.4");
		expect(fetch).toHaveBeenCalledTimes(1);
		now = 6 * 60_000;
		await latest();
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("falls back to the last version it read, then to the built-in one, when the feed cannot be read", async () => {
		let now = 0;
		let fail = true;
		const fetch = vi.fn(async () => {
			if (fail) throw new Error("offline");
			return new Response(FEED, { status: 200 });
		});
		const latest = latestDesktopResolver({
			fetch,
			now: () => now,
			fallback: "0.2.0",
		});
		expect(await latest()).toBe("0.2.0");
		fail = false;
		now = 60_000;
		// A failure is retried soon, not held for five minutes.
		expect(await latest()).toBe("0.3.0-beta.4");
		fail = true;
		now = 10 * 60_000;
		expect(await latest()).toBe("0.3.0-beta.4");
	});

	it("treats a not-found or unreadable feed as a failure", async () => {
		const latest = latestDesktopResolver({
			fetch: vi.fn(async () => new Response("nope", { status: 404 })),
			now: () => 0,
			fallback: "0.2.0",
		});
		expect(await latest()).toBe("0.2.0");
	});

	it("answers null, not a made-up version, when there is no fallback and nothing was read", async () => {
		const latest = latestDesktopResolver({
			fetch: vi.fn(async () => new Response("nope", { status: 500 })),
			now: () => 0,
			fallback: null,
		});
		expect(await latest()).toBeNull();
	});
});
