import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { ChannelCall } from "../../../../src/domain/remote-channel.ts";
import { createRemoteChannelHost } from "./remote-channel-host.ts";

/**
 * What the app serves a browser for one chat (Files and Diff), against a real
 * repository and the chat's real worktree: only what the chat's own Files
 * list shows, never a path outside the worktree, never git's insides or an
 * ignored file such as `.env`.
 */
const SESSION = "abcdef12-0000-4000-8000-000000000000";
let base: string;
let repo: string;
let worktree: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, stdio: "pipe" });

beforeEach(() => {
	base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "yt-remote-")));
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	git(repo, "init", "--quiet", "-b", "main");
	git(repo, "config", "user.email", "t@example.com");
	git(repo, "config", "user.name", "t");
	fs.writeFileSync(path.join(repo, "README.md"), "# hi\n");
	fs.writeFileSync(path.join(repo, ".gitignore"), ".env\n");
	git(repo, "add", ".");
	git(repo, "commit", "--quiet", "-m", "init");
	worktree = path.join(base, ".ytimesy-worktrees", "app-abcdef12");
	git(
		repo,
		"worktree",
		"add",
		"--quiet",
		"-b",
		"ytimesy/local-abcdef12",
		worktree,
	);
	fs.writeFileSync(path.join(worktree, ".env"), "SECRET=1\n");
	fs.writeFileSync(path.join(base, "outside.txt"), "outside\n");
	fs.symlinkSync(
		path.join(base, "outside.txt"),
		path.join(worktree, "link.txt"),
	);
	fs.writeFileSync(path.join(worktree, "README.md"), "# hi there\n");
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

function host() {
	return createRemoteChannelHost({ allows: (folder) => folder === repo });
}
const context = {
	chatId: SESSION,
	viewer: { id: "viewer-1", label: "Chrome on Mac" },
	signal: new AbortController().signal,
	emit: async () => "ok" as const,
};
const serve = (call: ChannelCall, folder: string | null = repo) =>
	host().serve(call, { ...context, folder });

describe("Files and Diff from another device", () => {
	it("says what it serves", async () => {
		const answer = await serve({ m: "hello" });
		expect(answer).toMatchObject({ ok: true });
		expect((answer as { data: { calls: string[] } }).data.calls).toEqual(
			expect.arrayContaining([
				"files.list",
				"files.read",
				"files.write",
				"diff",
			]),
		);
	});

	it("lists what the chat's Files list shows: no ignored file, no link out", async () => {
		const answer = await serve({ m: "files.list" });
		expect(answer).toEqual({
			ok: true,
			data: { paths: [".gitignore", "README.md"], truncated: false },
		});
	});

	it("opens a listed file with its version", async () => {
		const answer = await serve({ m: "files.read", path: "README.md" });
		expect(answer).toMatchObject({
			ok: true,
			data: { text: "# hi there\n", truncated: false },
		});
	});

	it("never opens an ignored file, git's insides, a link out or a path that climbs", async () => {
		for (const path of [
			".env",
			".git",
			".git/HEAD",
			"link.txt",
			"../outside.txt",
			"/etc/hosts",
		])
			expect(await serve({ m: "files.read", path }), path).toMatchObject({
				ok: false,
			});
	});

	it("a chat whose folder this computer did not pick, or that has none, gets nothing", async () => {
		expect(await serve({ m: "files.list" }, "/somewhere/else")).toEqual({
			ok: false,
			code: "not-found",
		});
		expect(await serve({ m: "files.list" }, null)).toEqual({
			ok: false,
			code: "no-folder",
		});
	});

	it("saves a listed file (Edit was decided before), and Diff shows the change", async () => {
		const read = (await serve({ m: "files.read", path: "README.md" })) as {
			data: { version: string };
		};
		const saved = await serve({
			m: "files.write",
			path: "README.md",
			text: "# saved from the web\n",
			base: { version: read.data.version },
		});
		expect(saved).toMatchObject({ ok: true, data: { saved: true } });
		expect(fs.readFileSync(path.join(worktree, "README.md"), "utf8")).toBe(
			"# saved from the web\n",
		);
		const diff = (await serve({ m: "diff" })) as {
			ok: true;
			data: { path: string; patch?: string }[];
		};
		expect(diff.ok).toBe(true);
		expect(diff.data.map((entry) => entry.path)).toEqual(["README.md"]);
	});

	it("never saves an ignored file or a link out", async () => {
		for (const path of [".env", "link.txt"])
			expect(
				await serve({
					m: "files.write",
					path,
					text: "x",
					base: { overwrite: true },
				}),
				path,
			).toMatchObject({ ok: false });
		expect(fs.readFileSync(path.join(worktree, ".env"), "utf8")).toBe(
			"SECRET=1\n",
		);
		expect(fs.readFileSync(path.join(base, "outside.txt"), "utf8")).toBe(
			"outside\n",
		);
	});
});

describe("the built-in browser from another device", () => {
	function withBrowser() {
		const done: string[] = [];
		const browser = {
			watch: async (
				open: { chatId: string },
				stream: { emit: (line: never) => Promise<string> },
			) => {
				done.push(`watch ${open.chatId}`);
				await stream.emit({ kind: "empty" } as never);
			},
			control: async (viewer: { id: string }, _chatId: string, on: boolean) => {
				done.push(`control ${viewer.id} ${on}`);
				return true;
			},
			input: async (viewerId: string) => viewerId === "viewer-1",
			navigate: async (viewerId: string, _chatId: string, url: string) => {
				if (url.includes("blocked")) throw new Error("That site is blocked.");
				return viewerId === "viewer-1";
			},
		};
		const served = createRemoteChannelHost({
			allows: (folder) => folder === repo,
			browser: browser as never,
		});
		return { served, done };
	}

	it("watches and takes over the chat's page, even for a chat with no folder", async () => {
		const { served, done } = withBrowser();
		const lines: unknown[] = [];
		expect(
			await served.serve(
				{ m: "browser.watch" },
				{
					...context,
					folder: null,
					emit: async (line) => {
						lines.push(line);
						return "ok";
					},
				},
			),
		).toEqual({ ok: true, data: undefined });
		expect(lines).toEqual([{ kind: "empty" }]);
		expect(
			await served.serve(
				{ m: "browser.control", on: true },
				{ ...context, folder: null },
			),
		).toEqual({ ok: true, data: undefined });
		expect(done).toEqual([`watch ${SESSION}`, "control viewer-1 true"]);
	});

	it("input and an address only for the browser holding the page; a blocked address is refused plainly", async () => {
		const { served } = withBrowser();
		const other = {
			...context,
			folder: repo,
			viewer: { id: "viewer-2", label: "x" },
		};
		expect(
			await served.serve(
				{ m: "browser.input", events: [{ type: "click", x: 1, y: 1 }] },
				other,
			),
		).toEqual({ ok: false, code: "not-found" });
		expect(
			await served.serve(
				{ m: "browser.navigate", url: "https://blocked.test" },
				{ ...context, folder: repo },
			),
		).toEqual({ ok: false, code: "bad-input" });
	});

	it("an app without the browser here says so", async () => {
		expect(await serve({ m: "browser.watch" })).toEqual({
			ok: false,
			code: "unsupported",
		});
	});
});

describe("a terminal from another device", () => {
	type Opened = { cwd: string; viewer: string; from?: number };
	function withTerminals() {
		const opened: Opened[] = [];
		const typed: string[] = [];
		const terminals = {
			open: async (
				open: { cwd: string; viewer: { id: string }; from?: number },
				stream: { emit: (line: never) => Promise<string> },
			) => {
				opened.push({
					cwd: open.cwd,
					viewer: open.viewer.id,
					...(open.from !== undefined ? { from: open.from } : {}),
				});
				await stream.emit({ kind: "data", at: 0, data: "$ " } as never);
			},
			input: (viewerId: string, _chatId: string, data: string) => {
				if (viewerId !== "viewer-1") return false;
				typed.push(data);
				return true;
			},
			resize: () => true,
			close: () => true,
		};
		const served = createRemoteChannelHost({
			allows: (folder) => folder === repo,
			terminals: terminals as never,
		});
		return { served, opened, typed };
	}

	it("opens a shell in the chat's own worktree and streams it", async () => {
		const { served, opened } = withTerminals();
		const lines: unknown[] = [];
		const answer = await served.serve(
			{ m: "terminal.open", cols: 80, rows: 24, from: 4 },
			{
				...context,
				folder: repo,
				emit: async (line) => {
					lines.push(line);
					return "ok";
				},
			},
		);
		expect(answer).toEqual({ ok: true, data: undefined });
		expect(opened).toEqual([{ cwd: worktree, viewer: "viewer-1", from: 4 }]);
		expect(lines).toEqual([{ kind: "data", at: 0, data: "$ " }]);
	});

	it("types into the browser's own shell only", async () => {
		const { served, typed } = withTerminals();
		expect(
			await served.serve(
				{ m: "terminal.input", data: "ls\r" },
				{ ...context, folder: repo },
			),
		).toEqual({ ok: true, data: undefined });
		expect(typed).toEqual(["ls\r"]);
		expect(
			await served.serve(
				{ m: "terminal.input", data: "ls\r" },
				{
					...context,
					folder: repo,
					viewer: { id: "viewer-2", label: "Safari on iPhone" },
				},
			),
		).toEqual({ ok: false, code: "not-found" });
	});

	it("no shell for a folder this computer did not pick, and none from an app without terminals", async () => {
		const { served, opened } = withTerminals();
		expect(
			await served.serve(
				{ m: "terminal.open", cols: 80, rows: 24 },
				{ ...context, folder: "/somewhere/else" },
			),
		).toEqual({ ok: false, code: "not-found" });
		expect(opened).toEqual([]);
		expect(await serve({ m: "terminal.open", cols: 80, rows: 24 })).toEqual({
			ok: false,
			code: "unsupported",
		});
	});

	it("says it serves terminals only when it has them", async () => {
		const { served } = withTerminals();
		const answer = (await served.serve(
			{ m: "hello" },
			{ ...context, folder: repo },
		)) as { data: { calls: string[] } };
		expect(answer.data.calls).toEqual(
			expect.arrayContaining(["terminal.open", "terminal.input"]),
		);
		const plain = (await serve({ m: "hello" })) as {
			data: { calls: string[] };
		};
		expect(plain.data.calls).not.toContain("terminal.open");
	});
});
