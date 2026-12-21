import { execFileSync } from "node:child_process";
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
import { modsDirectory, openModsRepo } from "./mods-repo";

let root = "";
beforeEach(() => {
	root = path.join(mkdtempSync(path.join(tmpdir(), "mods-repo-")), "mods");
});
afterEach(() => rmSync(path.dirname(root), { recursive: true, force: true }));

const write = (file: string, text: string) => {
	mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
	writeFileSync(path.join(root, file), text);
};
const log = () =>
	execFileSync("git", ["log", "--format=%s%x1f%ae"], { cwd: root })
		.toString()
		.trim()
		.split("\n");

describe("modsDirectory", () => {
	it("is a folder of the app's data", () => {
		expect(modsDirectory("/data")).toBe(path.join("/data", "mods"));
	});
});

describe("the mods repo", () => {
	it("its status fingerprint moves when a changed file is changed again (same name, same git status)", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/a.css", "a { color: red; }\n");
		const first = await repo.status();
		expect(await repo.status()).toBe(first);
		write("styles/a.css", "a { color: blue; }\n");
		expect(await repo.status()).not.toBe(first);
	});

	it("starts as a git repo holding the guide, committed with the app's own non-routable identity", async () => {
		const repo = await openModsRepo(root, [
			{ path: "AGENTS.md", text: "# Guide\n" },
		]);
		expect(readFileSync(path.join(root, "AGENTS.md"), "utf8")).toBe(
			"# Guide\n",
		);
		expect(log()).toEqual(["Set up customizations\u001fmods@ytimesy.invalid"]);
		expect(await repo.history()).toHaveLength(1);
	});

	it("rewrites a changed guide on the next start and records it", async () => {
		await openModsRepo(root, [{ path: "AGENTS.md", text: "v1\n" }]);
		await openModsRepo(root, [{ path: "AGENTS.md", text: "v2\n" }]);
		expect(readFileSync(path.join(root, "AGENTS.md"), "utf8")).toBe("v2\n");
		expect(log()[0]).toMatch(/^Updated the guide/);
	});

	it("reads user styles in name order and skips anything that is not CSS", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/b.css", "b{}");
		write("styles/a.css", "a{}");
		write("styles/notes.md", "no");
		expect(repo.readStyles()).toEqual([
			{ path: "styles/a.css", css: "a{}" },
			{ path: "styles/b.css", css: "b{}" },
		]);
	});

	it("leaves out a style file that is too large", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/big.css", "x".repeat(300 * 1024));
		expect(repo.readStyles()).toEqual([]);
	});

	it("a checkpoint commits what changed, and does nothing when nothing did", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/a.css", "a{}");
		expect((await repo.checkpoint("After: make it compact")).committed).toBe(
			true,
		);
		expect((await repo.checkpoint("again")).committed).toBe(false);
		expect(log()[0]).toMatch(/^After: make it compact/);
	});

	it("undo drops uncommitted edits first, then the last checkpoint, and never the set-up commit", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/a.css", "a{}");
		await repo.checkpoint("After: add a");
		write("styles/a.css", "changed{}");
		expect(await repo.undo()).toEqual({ undone: "Unsaved changes" });
		expect(readFileSync(path.join(root, "styles/a.css"), "utf8")).toBe("a{}");
		expect(await repo.undo()).toEqual({ undone: "After: add a" });
		expect(existsSync(path.join(root, "styles/a.css"))).toBe(false);
		expect(await repo.undo()).toEqual({ undone: null });
	});

	it("an undone version stays in the history and can be restored", async () => {
		const repo = await openModsRepo(root, []);
		write("styles/a.css", "a{}");
		await repo.checkpoint("After: add a");
		const [added] = await repo.history("styles/a.css");
		await repo.undo();
		expect(existsSync(path.join(root, "styles/a.css"))).toBe(false);
		await repo.restore("styles/a.css", added?.hash ?? "");
		expect(readFileSync(path.join(root, "styles/a.css"), "utf8")).toBe("a{}");
		expect(log()[0]).toMatch(/^Restored styles\/a.css/);
	});

	it("restoring a path to a version without it removes it", async () => {
		const repo = await openModsRepo(root, []);
		const [setup] = await repo.history();
		write("styles/a.css", "a{}");
		await repo.checkpoint("After: add a");
		await repo.restore("styles/a.css", setup?.hash ?? "");
		expect(existsSync(path.join(root, "styles/a.css"))).toBe(false);
	});

	it("refuses paths outside the repo and ids that are not commits", async () => {
		const repo = await openModsRepo(root, []);
		const [setup] = await repo.history();
		await expect(repo.restore("../x", setup?.hash ?? "")).rejects.toThrow();
		await expect(repo.restore("styles", "HEAD; rm -rf /")).rejects.toThrow();
	});

	it("ignores the person's own git configuration (hooks, signing)", async () => {
		const home = path.dirname(root);
		writeFileSync(
			path.join(home, ".gitconfig"),
			"[commit]\n\tgpgsign = true\n[user]\n\temail = someone@example.com\n",
		);
		const previous = process.env.GIT_CONFIG_GLOBAL;
		process.env.GIT_CONFIG_GLOBAL = path.join(home, ".gitconfig");
		try {
			await openModsRepo(root, [{ path: "AGENTS.md", text: "x" }]);
			expect(log()[0]).toContain("mods@ytimesy.invalid");
		} finally {
			if (previous === undefined) delete process.env.GIT_CONFIG_GLOBAL;
			else process.env.GIT_CONFIG_GLOBAL = previous;
		}
	});

	it("sizes the unsaved change: files, lines, a new mod, and custom properties set", async () => {
		const repo = await openModsRepo(root, []);
		expect(await repo.changeSize()).toEqual({
			files: 0,
			lines: 0,
			newMod: false,
			themeVars: 0,
		});
		write("styles/a.css", "body { color: red; }\n");
		expect(await repo.changeSize()).toEqual({
			files: 1,
			lines: 1,
			newMod: false,
			themeVars: 0,
		});
		await repo.checkpoint("a");
		write("styles/a.css", ":root {\n--bg: #111;\n--fg: #eee;\n}\n");
		write("band/mod.json", "{}\n");
		const size = await repo.changeSize();
		expect(size).toMatchObject({ files: 2, newMod: true, themeVars: 2 });
		expect(size.lines).toBeGreaterThanOrEqual(5);
	});
});
