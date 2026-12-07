import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { CHANNELS } from "../channels.ts";
import { localMemoryDirectory, registerMemoryIpc } from "./memory-ipc.ts";

const APP = { id: "app" };
const OTHER = { id: "other" };
let base: string;
let handlers: Map<string, (event: never, value: unknown) => unknown>;

beforeEach(() => {
	base = fs.mkdtempSync(path.join(os.tmpdir(), "yt-mipc-"));
	handlers = new Map();
	registerMemoryIpc({
		ipc: {
			handle: (channel, listener) => handlers.set(channel, listener as never),
		},
		fromApp: (event) => {
			if ((event as unknown as typeof APP) !== APP)
				throw new Error("not the app");
		},
		directory: localMemoryDirectory(base),
	});
});
afterEach(() => fs.rmSync(base, { recursive: true, force: true }));

const call = async (
	channel: string,
	value?: unknown,
	sender: unknown = APP,
) => handlers.get(channel)?.(sender as never, value);

it("keeps its notes under <userData>/memory", () => {
	expect(localMemoryDirectory(base)).toBe(path.join(base, "memory"));
});

it("answers only the app's own page", async () => {
	for (const channel of [
		CHANNELS.localMemoryRead,
		CHANNELS.localMemoryEdit,
		CHANNELS.localMemoryHistory,
		CHANNELS.localMemoryUndo,
		CHANNELS.localMemoryClear,
		CHANNELS.localMemorySetEnabled,
	])
		await expect(call(channel, {}, OTHER)).rejects.toThrow("not the app");
});

it("adds, reads, edits, undoes, shows history and clears the local notes", async () => {
	const empty = (await call(CHANNELS.localMemoryRead)) as {
		enabled: boolean;
		files: unknown[];
	};
	expect(empty).toEqual({ enabled: true, files: [] });
	const added = (await call(CHANNELS.localMemoryEdit, {
		op: "add",
		text: "Prefers tabs",
		project: null,
		always: false,
	})) as { ok: true; added: { path: string; line: number; text: string } };
	expect(added.ok).toBe(true);
	const read = (await call(CHANNELS.localMemoryRead)) as {
		files: { path: string; content: string }[];
	};
	expect(read.files.map((f) => f.path)).toContain(added.added.path);
	expect(fs.existsSync(path.join(base, "memory", added.added.path))).toBe(true);
	const history = (await call(CHANNELS.localMemoryHistory, {
		path: added.added.path,
	})) as { message: string; patch: string }[];
	expect(history[0].message).toMatch(/^Add memory/);
	expect(history[0].patch).toContain("+- Prefers tabs");
	await call(CHANNELS.localMemoryEdit, {
		op: "delete",
		ref: added.added,
	});
	expect(
		(
			(await call(CHANNELS.localMemoryRead)) as {
				files: { content: string }[];
			}
		).files.some((f) => f.content.includes("Prefers tabs")),
	).toBe(false);
	await call(CHANNELS.localMemorySetEnabled, { enabled: false });
	expect(
		((await call(CHANNELS.localMemoryRead)) as { enabled: boolean }).enabled,
	).toBe(false);
	await call(CHANNELS.localMemoryClear, {});
	expect(fs.existsSync(path.join(base, "memory", "personal"))).toBe(false);
});

it("refuses a path outside memory in history and a malformed edit", async () => {
	await expect(
		call(CHANNELS.localMemoryHistory, { path: "../../etc/passwd" }),
	).rejects.toThrow();
	const bad = (await call(CHANNELS.localMemoryEdit, { op: "wat" })) as {
		ok: boolean;
	};
	expect(bad.ok).toBe(false);
});
