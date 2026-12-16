import { describe, expect, it } from "vitest";
import { createLinkOpener, type LinkFailure } from "./open-link.ts";

const APP = "https://ytimesy.com";

function setup(open: (url: string) => Promise<void> | void) {
	const opened: string[] = [];
	const failures: LinkFailure[] = [];
	const opener = createLinkOpener({
		appOrigin: APP,
		openExternal: (url) => {
			opened.push(url);
			return open(url);
		},
		onFailure: (failure) => failures.push(failure),
	});
	return { opener, opened, failures };
}

describe("createLinkOpener", () => {
	it("hands an http(s) link to the browser once, with the exact address", async () => {
		const { opener, opened, failures } = setup(async () => {});
		const url = "https://example.com/a%20b?x=1&y=2#top";
		expect(await opener.open(url)).toBe(true);
		expect(opened).toEqual([url]);
		expect(failures).toEqual([]);
	});

	it("opens mail links too", async () => {
		const { opener, opened } = setup(async () => {});
		expect(await opener.open("mailto:hi@example.com")).toBe(true);
		expect(opened).toEqual(["mailto:hi@example.com"]);
	});

	it("reports a hand-off that rejects, with the link", async () => {
		const { opener, opened, failures } = setup(() =>
			Promise.reject(new Error("no handler")),
		);
		expect(await opener.open("https://example.com/x")).toBe(false);
		expect(opened).toEqual(["https://example.com/x"]);
		expect(failures).toEqual([
			{ url: "https://example.com/x", reason: "failed" },
		]);
	});

	it("reports a hand-off that throws at once", async () => {
		const { opener, failures } = setup(() => {
			throw new Error("boom");
		});
		expect(await opener.open("https://example.com/x")).toBe(false);
		expect(failures).toEqual([
			{ url: "https://example.com/x", reason: "failed" },
		]);
	});

	it("reports a dropped link (file:, unknown scheme, unparsable) and never opens it", async () => {
		const { opener, opened, failures } = setup(async () => {});
		for (const url of ["file:///etc/passwd", "ftp://x.test/", "not a url"])
			expect(await opener.open(url)).toBe(false);
		expect(opened).toEqual([]);
		expect(failures.map((failure) => failure.reason)).toEqual([
			"blocked",
			"blocked",
			"blocked",
		]);
	});

	it("a retry that fails reports nothing by itself (the page shows it)", async () => {
		const { opener, failures } = setup(() => Promise.reject(new Error("no")));
		expect(await opener.retry("https://example.com/x")).toBe(false);
		expect(failures).toEqual([]);
	});

	it("a retry opens only what a click could have opened", async () => {
		const { opener, opened } = setup(async () => {});
		expect(await opener.retry("https://example.com/x")).toBe(true);
		expect(await opener.retry("file:///etc/passwd")).toBe(false);
		expect(await opener.retry(`${APP}/projects/1`)).toBe(false);
		expect(opened).toEqual(["https://example.com/x"]);
	});
});
