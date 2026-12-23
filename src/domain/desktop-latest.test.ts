import { describe, expect, it, vi } from "vitest";
import {
	feedVersion,
	latestMacDmg,
	macDmgFromFeed,
	universalDmgUrl,
} from "./desktop-latest";

const RELEASES = "https://github.com/y-times-y/ytimesy/releases/download";
const feed = (version: string, builds: readonly string[]) =>
	`version: ${version}
files:
${["zip", "dmg"]
	.flatMap((ext) =>
		builds.map(
			(build) =>
				`  - url: ${RELEASES}/desktop-v${version}/ytimesy-${version}-mac-${build}.${ext}
    sha512: abc
    size: 1
`,
		),
	)
	.join("")}path: x
releaseDate: '2026-12-11T00:00:00.000Z'
`;
const UNIVERSAL = feed("0.2.0-beta.10", ["universal"]);
const SPLIT = feed("0.2.0-beta.11", ["x64", "arm64"]);
const url = (version: string, build: string) =>
	`${RELEASES}/desktop-v${version}/ytimesy-${version}-mac-${build}.dmg`;

describe("the newest desktop version, read from the update feed", () => {
	it("reads the version line of the feed file", () => {
		expect(feedVersion(SPLIT)).toBe("0.2.0-beta.11");
		expect(feedVersion("version: '1.2.3'\n")).toBe("1.2.3");
	});

	it("refuses anything that is not a plain version (it goes into a URL)", () => {
		expect(feedVersion("version: ../../evil\n")).toBeNull();
		expect(feedVersion("version: 1.2.3/x?y\n")).toBeNull();
		expect(feedVersion("nothing here")).toBeNull();
		expect(feedVersion("")).toBeNull();
	});
});

describe("the installer for each kind of Mac, from the files the release names", () => {
	it("a release with one universal file gives it to both", () => {
		for (const cpu of ["arm64", "x64"] as const)
			expect(macDmgFromFeed(UNIVERSAL, cpu)).toBe(
				url("0.2.0-beta.10", "universal"),
			);
	});

	it("a release with two files gives each its own", () => {
		expect(macDmgFromFeed(SPLIT, "arm64")).toBe(url("0.2.0-beta.11", "arm64"));
		expect(macDmgFromFeed(SPLIT, "x64")).toBe(url("0.2.0-beta.11", "x64"));
	});

	it("never makes up a file the release does not name, nor leaves our releases", () => {
		expect(macDmgFromFeed(feed("0.2.0-beta.11", ["arm64"]), "x64")).toBeNull();
		expect(macDmgFromFeed("version: 1.2.3\n", "arm64")).toBeNull();
		expect(
			macDmgFromFeed(SPLIT.replaceAll("y-times-y", "someone"), "arm64"),
		).toBeNull();
		expect(macDmgFromFeed("", "arm64")).toBeNull();
	});
});

describe("resolving the newest installer", () => {
	const ok = (text: string) =>
		vi.fn(async () => new Response(text, { status: 200 }));

	it("asks the feed once for both kinds, and keeps the answer for five minutes", async () => {
		let now = 0;
		const fetch = ok(SPLIT);
		const latest = latestMacDmg({ fetch, now: () => now, fallback: "0.2.0" });
		expect(await latest("arm64")).toBe(url("0.2.0-beta.11", "arm64"));
		now = 4 * 60_000;
		expect(await latest("x64")).toBe(url("0.2.0-beta.11", "x64"));
		expect(fetch).toHaveBeenCalledTimes(1);
		now = 6 * 60_000;
		await latest("arm64");
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("moves both links by itself when the split release is promoted, and back on a rollback", async () => {
		let now = 0;
		let live = UNIVERSAL;
		const latest = latestMacDmg({
			fetch: async () => new Response(live),
			now: () => now,
			fallback: "0.2.0-beta.3",
		});
		const both = async () => [await latest("arm64"), await latest("x64")];
		const universal = url("0.2.0-beta.10", "universal");
		expect(await both()).toEqual([universal, universal]);
		live = SPLIT;
		now += 6 * 60_000;
		expect(await both()).toEqual([
			url("0.2.0-beta.11", "arm64"),
			url("0.2.0-beta.11", "x64"),
		]);
		live = UNIVERSAL;
		now += 6 * 60_000;
		expect(await both()).toEqual([universal, universal]);
	});

	it("falls back to the last feed it read, then to the built-in universal version", async () => {
		let now = 0;
		let fail = true;
		const latest = latestMacDmg({
			fetch: async () => {
				if (fail) throw new Error("offline");
				return new Response(SPLIT);
			},
			now: () => now,
			fallback: "0.2.0-beta.3",
		});
		expect(await latest("arm64")).toBe(universalDmgUrl("0.2.0-beta.3"));
		fail = false;
		now = 60_000;
		// A failure is retried soon, not held for five minutes.
		expect(await latest("arm64")).toBe(url("0.2.0-beta.11", "arm64"));
		fail = true;
		now = 10 * 60_000;
		expect(await latest("x64")).toBe(url("0.2.0-beta.11", "x64"));
	});

	it("treats a not-found or unreadable feed as a failure", async () => {
		const latest = latestMacDmg({
			fetch: async () => new Response("nope", { status: 404 }),
			now: () => 0,
			fallback: "0.2.0-beta.3",
		});
		expect(await latest("x64")).toBe(universalDmgUrl("0.2.0-beta.3"));
	});
});
