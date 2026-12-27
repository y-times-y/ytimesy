import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CHANNELS } from "../channels.ts";
import { registerChatFilesIpc } from "./chat-files-ipc.ts";

const SESSION = "abcdef12-0000-4000-8000-000000000000";
const APP_SENDER = { id: "app" };
const OTHER_SENDER = { id: "other" };
let base: string;
let repo: string;
let worktree: string;
let handlers: Map<string, (event: never, value: unknown) => unknown>;

beforeEach(() => {
	base = fs.realpathSync.native(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-fipc-")),
	);
	repo = path.join(base, "app");
	fs.mkdirSync(repo);
	const git = (...args: string[]) =>
		execFileSync("git", args, { cwd: repo, stdio: "pipe" });
	git("init", "--quiet", "-b", "main");
	git("config", "user.email", "t@example.com");
	git("config", "user.name", "t");
	git("config", "core.autocrlf", "false");
	fs.writeFileSync(path.join(repo, "a.txt"), "a\n");
	git("add", ".");
	git("commit", "--quiet", "-m", "init");
	worktree = path.join(base, ".ytimesy-worktrees", "app-abcdef12");
	git("worktree", "add", "--quiet", "-b", "ytimesy/local-abcdef12", worktree);
	handlers = new Map();
	registerChatFilesIpc({
		ipc: {
			handle: (channel, listener) => handlers.set(channel, listener as never),
		},
		fromApp: (event) => {
			if ((event as unknown as { sender: unknown }).sender !== APP_SENDER)
				throw new Error("Not available on this page.");
		},
		allows: (folder) => folder === repo,
	});
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const invoke = (channel: string, sender: unknown, value: unknown) =>
	Promise.resolve().then(() =>
		handlers.get(channel)?.({ sender } as never, value),
	);
const request = (extra: Record<string, unknown> = {}) => ({
	folder: repo,
	sessionId: SESSION,
	relativePath: "a.txt",
	text: "mine\n",
	base: { overwrite: true },
	...extra,
});

it("registers the Files calls, each on its own channel", () => {
	expect([...handlers.keys()].sort()).toEqual(
		[
			CHANNELS.localListChatFiles,
			CHANNELS.localReadChatFile,
			CHANNELS.localWriteChatFile,
			CHANNELS.localReadChatChanges,
		].sort(),
	);
});

it("reads the worktree's changes for the app's page only, and sees a saved edit", async () => {
	await invoke(CHANNELS.localWriteChatFile, APP_SENDER, request());
	const changes = (await invoke(
		CHANNELS.localReadChatChanges,
		APP_SENDER,
		request(),
	)) as { path: string }[];
	expect(changes.map((c) => c.path)).toEqual(["a.txt"]);
	await expect(
		invoke(CHANNELS.localReadChatChanges, OTHER_SENDER, request()),
	).rejects.toThrow("Not available");
});

it("saves for the app's page", async () => {
	await expect(
		invoke(CHANNELS.localWriteChatFile, APP_SENDER, request()),
	).resolves.toMatchObject({ saved: true });
	expect(fs.readFileSync(path.join(worktree, "a.txt"), "utf8")).toBe("mine\n");
});

it("answers no other page: nothing is written, read or listed", async () => {
	for (const channel of [
		CHANNELS.localWriteChatFile,
		CHANNELS.localReadChatFile,
		CHANNELS.localListChatFiles,
		CHANNELS.localReadChatChanges,
	])
		await expect(invoke(channel, OTHER_SENDER, request())).rejects.toThrow(
			"Not available",
		);
	expect(fs.readFileSync(path.join(worktree, "a.txt"), "utf8")).toBe("a\n");
});

it("works on the picked folder a chat's recorded folder stands for, not on the string the page sent", async () => {
	handlers = new Map();
	const recorded = path.join(base, "moved-away", "app");
	registerChatFilesIpc({
		ipc: {
			handle: (channel, listener) => handlers.set(channel, listener as never),
		},
		fromApp: () => undefined,
		allows: (folder) => folder === repo,
		allowedFolder: (folder) => (folder === recorded ? repo : null),
	});
	const listed = (await invoke(
		CHANNELS.localListChatFiles,
		APP_SENDER,
		request({ folder: recorded }),
	)) as { paths: string[] };
	expect(listed.paths).toContain("a.txt");
	await expect(
		invoke(CHANNELS.localListChatFiles, APP_SENDER, request({ folder: base })),
	).rejects.toThrow("did not pick");
});

it("takes only a picked folder and a relative path from the page", async () => {
	await expect(
		invoke(CHANNELS.localWriteChatFile, APP_SENDER, request({ folder: base })),
	).rejects.toThrow("did not pick");
	await expect(
		invoke(
			CHANNELS.localWriteChatFile,
			APP_SENDER,
			request({ relativePath: "../a.txt" }),
		),
	).rejects.toThrow("Invalid path");
	// A directory the page names itself is ignored: only folder and chat id count.
	await expect(
		invoke(
			CHANNELS.localWriteChatFile,
			APP_SENDER,
			request({ directory: base, relativePath: path.join(base, "a.txt") }),
		),
	).rejects.toThrow("Invalid path");
	await expect(
		invoke(CHANNELS.localWriteChatFile, APP_SENDER, undefined),
	).rejects.toThrow();
});
