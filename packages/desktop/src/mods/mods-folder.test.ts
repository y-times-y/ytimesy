import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { installSource, modsFolder } from "./mods-folder";
import { openModsRepo } from "./mods-repo";

let base = "";
let root = "";
beforeEach(() => {
	base = mkdtempSync(path.join(tmpdir(), "mods-folder-"));
	root = path.join(base, "mods");
});
afterEach(() => rmSync(base, { recursive: true, force: true }));

const manifest = (id: string, extra: Record<string, unknown> = {}) =>
	JSON.stringify({
		id,
		name: id,
		version: "1.0.0",
		api: 1,
		capabilities: ["chat.read"],
		slots: [
			{ type: "panel.tab", id: "tab", title: "Tab", entry: "panel.html" },
		],
		...extra,
	});
const write = (file: string, text: string) => {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), text);
};
const read = (file: string) => readFileSync(path.join(root, file), "utf8");

async function open() {
	const repo = await openModsRepo(root, []);
	return { repo, mods: modsFolder(repo) };
}

describe("reading mods", () => {
	it("lists each folder with a mod.json and its text files; styles and hidden files are not mods", async () => {
		const { mods } = await open();
		write("pr-checklist/mod.json", manifest("pr-checklist"));
		write("pr-checklist/panel.html", "<p>x</p>");
		write("pr-checklist/.secret", "no");
		write("styles/a.css", "a{}");
		write("loose/readme.md", "not a mod");
		expect(mods.read()).toEqual([
			{
				folder: "pr-checklist",
				files: {
					"mod.json": manifest("pr-checklist"),
					"panel.html": "<p>x</p>",
				},
			},
		]);
	});

	it("never follows a link out of the folder", async () => {
		const { mods } = await open();
		write("linked/mod.json", manifest("linked"));
		writeFileSync(path.join(base, "outside.js"), "secret");
		symlinkSync(
			path.join(base, "outside.js"),
			path.join(root, "linked/panel.js"),
		);
		expect(mods.read()[0]?.files["panel.js"]).toBeUndefined();
	});
});

describe("the last working version", () => {
	it("a crash goes back to the version that last loaded cleanly, as a new version", async () => {
		const { repo, mods } = await open();
		write("demo/mod.json", manifest("demo"));
		write("demo/panel.html", "good");
		await repo.checkpoint("After: add demo");
		await mods.markGood("demo");
		write("demo/panel.html", "broken");
		await repo.checkpoint("After: break demo");
		expect(await mods.revertToGood("demo")).toEqual({ action: "reverted" });
		expect(read("demo/panel.html")).toBe("good");
		expect((await repo.history())[0]?.label).toBe(
			"Went back to the last working version of demo",
		);
	});

	it("keeps unsaved edits elsewhere in the folder when going back", async () => {
		const { repo, mods } = await open();
		write("demo/mod.json", manifest("demo"));
		write("demo/panel.html", "good");
		await mods.markGood("demo");
		await repo.checkpoint("After: add demo");
		write("styles/mine.css", "a{}");
		write("demo/panel.html", "broken");
		await mods.revertToGood("demo");
		expect(read("styles/mine.css")).toBe("a{}");
	});

	it("a mod that never loaded cleanly has nothing to go back to", async () => {
		const { mods } = await open();
		write("fresh/mod.json", manifest("fresh"));
		expect(await mods.revertToGood("fresh")).toEqual({ action: "none" });
		expect(existsSync(path.join(root, "fresh/mod.json"))).toBe(true);
	});
});

describe("reset, remove and add", () => {
	it("reset brings back the first version of one mod only", async () => {
		const { repo, mods } = await open();
		await mods.add(
			"demo",
			{ "mod.json": manifest("demo"), "panel.html": "v1" },
			"Added demo",
		);
		write("demo/panel.html", "v2");
		write("other/mod.json", manifest("other"));
		await repo.checkpoint("After: change");
		await mods.reset("demo");
		expect(read("demo/panel.html")).toBe("v1");
		expect(existsSync(path.join(root, "other/mod.json"))).toBe(true);
	});

	it("remove deletes the mod as a version that can be undone", async () => {
		const { repo, mods } = await open();
		await mods.add(
			"demo",
			{ "mod.json": manifest("demo"), "panel.html": "v1" },
			"Added demo",
		);
		await mods.remove("demo");
		expect(existsSync(path.join(root, "demo"))).toBe(false);
		await repo.undo();
		expect(read("demo/panel.html")).toBe("v1");
	});

	it("add refuses a file outside the mod and a reserved name", async () => {
		const { mods } = await open();
		await expect(mods.add("demo", { "../x.txt": "no" }, "x")).rejects.toThrow();
		await expect(
			mods.add("styles", { "mod.json": "{}" }, "x"),
		).rejects.toThrow();
	});
});

describe("install from a git address", () => {
	function publishedMod(id: string, extra: Record<string, unknown> = {}) {
		const dir = path.join(base, `published-${id}`);
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "mod.json"), manifest(id, extra));
		writeFileSync(path.join(dir, "panel.html"), "<p>shared</p>");
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.invalid",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.invalid",
		};
		execFileSync("git", ["init", "-q", "-b", "main"], { cwd: dir, env });
		execFileSync("git", ["add", "."], { cwd: dir, env });
		execFileSync("git", ["commit", "-qm", "mod"], { cwd: dir, env });
		return dir;
	}

	it("shows what the mod can do first and installs nothing until confirmed", async () => {
		const { mods } = await open();
		const preview = await mods.previewInstall(
			pathToFileURL(
				publishedMod("shared", {
					capabilities: ["chat.read", "net"],
					net: ["api.github.com"],
				}),
			).href,
		);
		expect(preview).toMatchObject({
			folder: "shared",
			kind: "mod",
			capabilities: ["chat.read", "net"],
			net: ["api.github.com"],
			replaces: false,
		});
		expect(existsSync(path.join(root, "shared"))).toBe(false);
		await mods.confirmInstall(preview.token);
		expect(read("shared/panel.html")).toBe("<p>shared</p>");
		expect(existsSync(path.join(root, "shared/.git"))).toBe(false);
	});

	it("a cancelled preview installs nothing, and its token cannot be used later", async () => {
		const { mods } = await open();
		const preview = await mods.previewInstall(publishedMod("shared"));
		mods.cancelInstall(preview.token);
		await expect(mods.confirmInstall(preview.token)).rejects.toThrow();
		expect(existsSync(path.join(root, "shared"))).toBe(false);
	});

	it("refuses addresses that are not https or a local repository, and repositories without a mod", async () => {
		expect(installSource("http://example.com/x.git")).toBeNull();
		expect(installSource("ext::sh -c touch% /tmp/pwned")).toBeNull();
		expect(installSource("git@github.com:a/b.git")).toBeNull();
		expect(installSource("https://github.com/a/b")).toBe(
			"https://github.com/a/b",
		);
		const { mods } = await open();
		const empty = path.join(base, "empty");
		mkdirSync(empty);
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_AUTHOR_NAME: "t",
			GIT_AUTHOR_EMAIL: "t@example.invalid",
			GIT_COMMITTER_NAME: "t",
			GIT_COMMITTER_EMAIL: "t@example.invalid",
		};
		execFileSync("git", ["init", "-q"], { cwd: empty, env });
		writeFileSync(path.join(empty, "x.txt"), "x");
		execFileSync("git", ["add", "."], { cwd: empty, env });
		execFileSync("git", ["commit", "-qm", "x"], { cwd: empty, env });
		await expect(mods.previewInstall(empty)).rejects.toThrow(/no mod.json/);
	});
});
