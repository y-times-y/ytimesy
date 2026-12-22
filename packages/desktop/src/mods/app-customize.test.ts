import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createAppCustomize } from "./app-customize";
import { openModsRepo } from "./mods-repo";

let root = "";
let safe = false;
beforeEach(() => {
	root = path.join(mkdtempSync(path.join(tmpdir(), "app-customize-")), "mods");
	safe = false;
});
afterEach(() => rmSync(path.dirname(root), { recursive: true, force: true }));

async function setup(
	plugins?: Parameters<typeof createAppCustomize>[0]["plugins"],
) {
	const repo = await openModsRepo(root, [
		{ path: "AGENTS.md", text: "# Guide\n" },
		{
			path: ".agents/skills/customize-ytimesy/SKILL.md",
			text: "# Customize ytimesy\nStyles go in styles/.\n",
		},
	]);
	const changed: string[] = [];
	const run = createAppCustomize({
		repo,
		guide: () => "# Customize ytimesy\nStyles go in styles/.",
		safeMode: () => safe,
		onChanged: () => changed.push("pushed"),
		...(plugins ? { plugins } : {}),
	});
	return { repo, run, changed };
}

const MANIFEST = JSON.stringify({
	id: "cost-panel",
	name: "Cost panel",
	version: "1.0.0",
	api: 1,
	slots: [
		{ type: "panel.tab", id: "cost", title: "Cost", entry: "panel.html" },
	],
});

describe("app_customize on the mods folder", () => {
	it("gives the guide and the files there now, never the folder's own guide or git", async () => {
		const { run } = await setup();
		writeFileSync(path.join(root, "styles", "old.css"), "a {}");
		const guide = await run({ action: "guide" });
		expect(guide).toContain("# Customize ytimesy");
		expect(guide).toContain("styles/old.css");
		const list = await run({ action: "list" });
		expect(list).toContain("styles/old.css");
		expect(list).not.toContain("AGENTS.md");
		expect(list).not.toContain(".git");
		expect(list).not.toContain(".gitkeep");
	});

	it("writes a style, reports the version before it, and reads it back", async () => {
		const { run, repo, changed } = await setup();
		const head = await repo.git(["rev-parse", "HEAD"]);
		const result = JSON.parse(
			await run({
				action: "write",
				path: "styles/mario.css",
				content: ":root { --app-bg: skyblue; }",
			}),
		);
		expect(result).toMatchObject({
			changed: true,
			path: "styles/mario.css",
			before: head,
			safeMode: false,
		});
		expect(readFileSync(path.join(root, "styles", "mario.css"), "utf8")).toBe(
			":root { --app-bg: skyblue; }",
		);
		expect(await run({ action: "read", path: "styles/mario.css" })).toBe(
			":root { --app-bg: skyblue; }",
		);
		expect(changed.length).toBe(1);
	});

	it("says when safe mode hides the change", async () => {
		const { run } = await setup();
		safe = true;
		const result = JSON.parse(
			await run({ action: "write", path: "styles/a.css", content: "a {}" }),
		);
		expect(result.safeMode).toBe(true);
		expect(result.note).toMatch(/safe mode/i);
	});

	it("never writes outside the folder, its git or its guide", async () => {
		const { run } = await setup();
		for (const target of [
			"../escape.css",
			"/tmp/escape.css",
			".git/config",
			"AGENTS.md",
			".agents/skills/customize-ytimesy/SKILL.md",
		])
			await expect(
				run({ action: "write", path: target, content: "x" }),
				target,
			).rejects.toThrow();
		expect(existsSync(path.join(path.dirname(root), "escape.css"))).toBe(false);
		expect(readFileSync(path.join(root, "AGENTS.md"), "utf8")).toBe(
			"# Guide\n",
		);
	});

	it("does not follow a link out of the folder", async () => {
		const { run } = await setup();
		const outside = path.join(path.dirname(root), "outside");
		mkdirSync(outside);
		const { symlinkSync } = await import("node:fs");
		symlinkSync(outside, path.join(root, "linked"));
		await expect(
			run({ action: "write", path: "linked/mod.json", content: MANIFEST }),
		).rejects.toThrow();
		expect(existsSync(path.join(outside, "mod.json"))).toBe(false);
	});

	it("checks a mod against the mod API, and leaves full-access plugins alone", async () => {
		const { run } = await setup();
		await expect(
			run({ action: "write", path: "cost-panel/mod.json", content: "{" }),
		).rejects.toThrow(/not valid JSON/);
		await run({
			action: "write",
			path: "cost-panel/mod.json",
			content: MANIFEST,
		});
		await run({
			action: "write",
			path: "cost-panel/panel.html",
			content: "<p>Cost</p>",
		});
		expect(existsSync(path.join(root, "cost-panel", "panel.html"))).toBe(true);
		// Without plugin support here, a plugin folder is refused.
		mkdirSync(path.join(root, "helper"));
		writeFileSync(
			path.join(root, "helper", "mod.json"),
			JSON.stringify({ kind: "plugin", node: "main.js" }),
		);
		await expect(
			run({ action: "write", path: "helper/main.js", content: "x" }),
		).rejects.toThrow(/plugin/i);
		await expect(run({ action: "delete", path: "helper" })).rejects.toThrow(
			/plugin/i,
		);
	});

	it("lets a chat write a plugin that is not allowed, and takes the allowance back when it changes one that is", async () => {
		const revoked: string[] = [];
		const trusted = new Set(["allowed-one"]);
		const { run } = await setup({
			trusted: (folder: string) => trusted.has(folder),
			revoke: (folder: string) => {
				trusted.delete(folder);
				revoked.push(folder);
			},
			approve: async () => ({ status: "approved" as const, note: "ok" }),
		});
		for (const folder of ["new-one", "allowed-one"]) {
			mkdirSync(path.join(root, folder));
			writeFileSync(
				path.join(root, folder, "mod.json"),
				JSON.stringify({ kind: "plugin", node: "plugin.js" }),
			);
		}
		await run({ action: "write", path: "new-one/plugin.js", content: "x" });
		expect(revoked).toEqual([]);
		await run({ action: "write", path: "allowed-one/plugin.js", content: "y" });
		expect(revoked).toEqual(["allowed-one"]);
		expect(
			readFileSync(path.join(root, "allowed-one", "plugin.js"), "utf8"),
		).toBe("y");
	});

	it("approve_plugin asks for approval of a plugin folder and answers what the person decided; it refuses anything else", async () => {
		const approved: string[] = [];
		const { run } = await setup({
			trusted: () => false,
			revoke: () => undefined,
			approve: async (folder: string) => {
				approved.push(folder);
				return { status: "declined" as const, note: "no" };
			},
		});
		mkdirSync(path.join(root, "helper"));
		writeFileSync(
			path.join(root, "helper", "mod.json"),
			JSON.stringify({ kind: "plugin", node: "plugin.js" }),
		);
		expect(
			JSON.parse(await run({ action: "approve_plugin", path: "helper" })),
		).toEqual({ status: "declined", note: "no" });
		expect(approved).toEqual(["helper"]);
		// A mod, a style, a file or a path outside is not approved as a plugin.
		await run({
			action: "write",
			path: "cost-panel/mod.json",
			content: MANIFEST,
		});
		for (const path of [
			"cost-panel",
			"helper/plugin.js",
			"styles/x.css",
			"../x",
		])
			await expect(run({ action: "approve_plugin", path })).rejects.toThrow();
		expect(approved).toEqual(["helper"]);
	});

	it("refuses path tricks aimed at a plugin's folder", async () => {
		const { run } = await setup({
			trusted: () => false,
			revoke: () => undefined,
			approve: async () => ({ status: "approved" as const, note: "ok" }),
		});
		for (const bad of [
			"../outside/plugin.js",
			"helper/../../outside/plugin.js",
			"/etc/plugin.js",
			".git/hooks/pre-commit",
		])
			await expect(
				run({ action: "write", path: bad, content: "x" }),
			).rejects.toThrow();
		expect(existsSync(path.join(path.dirname(root), "outside"))).toBe(false);
	});

	it("deletes a style or a whole mod, and refuses what is not there", async () => {
		const { run } = await setup();
		await run({
			action: "write",
			path: "cost-panel/mod.json",
			content: MANIFEST,
		});
		const result = JSON.parse(
			await run({ action: "delete", path: "cost-panel" }),
		);
		expect(result).toMatchObject({ changed: true, path: "cost-panel" });
		expect(existsSync(path.join(root, "cost-panel"))).toBe(false);
		await expect(
			run({ action: "delete", path: "styles/none.css" }),
		).rejects.toThrow(/No /);
	});

	it("is one version per turn: the checkpoint commits it, and restoring the version before undoes it", async () => {
		const { run, repo } = await setup();
		const result = JSON.parse(
			await run({ action: "write", path: "styles/mario.css", content: "a {}" }),
		);
		expect((await repo.checkpoint("After: make it Mario")).committed).toBe(
			true,
		);
		await repo.restore("styles/mario.css", result.before);
		expect(existsSync(path.join(root, "styles", "mario.css"))).toBe(false);
	});

	it("refuses an unknown action", async () => {
		const { run } = await setup();
		await expect(run({ action: "format" })).rejects.toThrow();
	});
});
