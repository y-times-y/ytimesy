import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createOriginHttpServer } from "./http-server";

/**
 * A release switch moves users between servers on different builds. A page
 * from the old build still asks for old hashed files, and a page from the new
 * one asks for new ones: each server also serves the previous releases' files
 * (YTIMESY_PUBLIC_FALLBACK_DIRS), so neither request ends in a 404.
 */
const folders: string[] = [];
const servers: { close(graceMs?: number): Promise<void> }[] = [];
afterEach(async () => {
	for (const server of servers.splice(0)) await server.close(50);
	for (const folder of folders.splice(0))
		rmSync(folder, { recursive: true, force: true });
});

function release(files: Record<string, string>) {
	const root = mkdtempSync(join(tmpdir(), "ytimesy-public-"));
	folders.push(root);
	for (const [name, text] of Object.entries(files)) {
		mkdirSync(join(root, name, ".."), { recursive: true });
		writeFileSync(join(root, name), text);
	}
	return root;
}

async function start(
	publicDir: string,
	publicFallbackDirs: string[],
	releasedAsset?: (name: string) => Promise<Uint8Array | null>,
) {
	const http = createOriginHttpServer({
		app: {
			// The app's own 404 page: HTML, with no cache header.
			fetch: async () =>
				new Response("app", {
					status: 404,
					headers: { "content-type": "text/html" },
				}),
			upgrade: async () => ({ kind: "none" }) as never,
		},
		publicDir,
		publicFallbackDirs,
		...(releasedAsset ? { releasedAsset } : {}),
	});
	const address = await http.listen(0, "127.0.0.1");
	servers.push(http);
	return `http://127.0.0.1:${address.port}`;
}

describe("static files across releases", () => {
	it("serves a hashed file from this release, else from a previous one", async () => {
		const current = release({ "assets/new-AAA.js": "new" });
		const previous = release({
			"assets/old-BBB.js": "old",
			"assets/new-AAA.js": "STALE",
		});
		const base = await start(current, [previous]);
		expect(await (await fetch(`${base}/assets/new-AAA.js`)).text()).toBe("new");
		expect(await (await fetch(`${base}/assets/old-BBB.js`)).text()).toBe("old");
	});

	it("falls back only for hashed files under /assets/, never for other paths", async () => {
		const current = release({ "robots.txt": "current" });
		const previous = release({
			"robots.txt": "previous",
			"favicon.ico": "icon",
		});
		const base = await start(current, [previous]);
		expect(await (await fetch(`${base}/robots.txt`)).text()).toBe("current");
		expect((await fetch(`${base}/favicon.ico`)).status).toBe(404);
	});

	it("is a 404 for a file no release has, and refuses a path that leaves the folder", async () => {
		const current = release({ "assets/a.js": "a" });
		const previous = release({ "assets/b.js": "b" });
		const base = await start(current, [previous]);
		expect((await fetch(`${base}/assets/missing.js`)).status).toBe(404);
		expect((await fetch(`${base}/assets/..%2f..%2fetc%2fpasswd`)).status).toBe(
			404,
		);
	});

	it("a missing file under /assets/ is never kept by a browser or a cache, and never the app's page", async () => {
		const base = await start(release({ "assets/a.js": "a" }), []);
		const missing = await fetch(`${base}/assets/styles-NOPE1234.css`);
		expect(missing.status).toBe(404);
		expect(missing.headers.get("cache-control")).toBe("no-store");
		expect(missing.headers.get("content-type")).not.toContain("text/html");
		// Any other missing path is still the app's to answer.
		expect(await (await fetch(`${base}/nowhere`)).text()).toBe("app");
	});

	it("a server still on the old release serves the next release's files, which it does not have on disk (2026-12-22: a page from the new server lost its styles)", async () => {
		const asked: string[] = [];
		const base = await start(
			release({ "assets/styles-OLD11111.css": "old" }),
			[],
			async (name) => {
				asked.push(name);
				return name === "styles-NEW22222.css" ? Buffer.from("new") : null;
			},
		);
		const next = await fetch(`${base}/assets/styles-NEW22222.css`);
		expect(next.status).toBe(200);
		expect(await next.text()).toBe("new");
		expect(next.headers.get("content-type")).toBe("text/css; charset=utf-8");
		expect(next.headers.get("cache-control")).toContain("immutable");
		// A file on disk never asks; one nobody has is the uncached 404.
		await (await fetch(`${base}/assets/styles-OLD11111.css`)).text();
		const none = await fetch(`${base}/assets/styles-NOPE1234.css`);
		expect(none.status).toBe(404);
		expect(none.headers.get("cache-control")).toBe("no-store");
		expect(asked).toEqual(["styles-NEW22222.css", "styles-NOPE1234.css"]);
	});

	it("a failed lookup of a released file is the same uncached 404", async () => {
		const base = await start(release({}), [], async () => {
			throw new Error("storage is down");
		});
		const response = await fetch(`${base}/assets/styles-NEW22222.css`);
		expect(response.status).toBe(404);
		expect(response.headers.get("cache-control")).toBe("no-store");
	});
});
