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

async function start(publicDir: string, publicFallbackDirs: string[]) {
	const http = createOriginHttpServer({
		app: {
			fetch: async () => new Response("app", { status: 404 }),
			upgrade: async () => ({ kind: "none" }) as never,
		},
		publicDir,
		publicFallbackDirs,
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
});
