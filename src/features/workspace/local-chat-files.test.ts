import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_BRIDGE_VERSION } from "#/domain/desktop-bridge";
import {
	canEditLocalFiles,
	localChangesQuery,
	localExplorerQuery,
	localSourceQuery,
	saveLocalFile,
} from "./local-chat-files";

const local = {
	folder: "/work/app",
	sessionId: "abcdef12-0000-4000-8000-000000000000",
};

afterEach(() => vi.unstubAllGlobals());

function bridge(files: Record<string, unknown>) {
	const calls: unknown[][] = [];
	vi.stubGlobal("window", {
		ytimesyDesktop: {
			version: DESKTOP_BRIDGE_VERSION,
			local: {
				listChatFiles: async (...args: unknown[]) => {
					calls.push(["list", ...args]);
					return { paths: Object.keys(files).sort(), truncated: false };
				},
				readChatFile: async (...args: unknown[]) => {
					calls.push(["read", ...args]);
					return files[args[2] as string];
				},
			},
		},
	});
	return calls;
}

it("lists the worktree through the bridge, with no machine in the listing", async () => {
	const calls = bridge({ "b.ts": { text: "x", truncated: false }, "a.md": {} });
	const listing = await new QueryClient().fetchQuery(localExplorerQuery(local));
	expect(listing).toEqual({ root: null, paths: ["a.md", "b.ts"] });
	expect(listing).not.toHaveProperty("machine");
	expect(calls).toEqual([["list", local.folder, local.sessionId]]);
});

it("reads a file's text, and says why a binary or large file has none", async () => {
	bridge({
		"a.ts": { text: "let a", truncated: false },
		"i.png": { binary: true },
		"big.log": { tooLarge: true },
	});
	const client = new QueryClient();
	expect(await client.fetchQuery(localSourceQuery(local, "a.ts"))).toEqual({
		path: "a.ts",
		text: "let a",
	});
	await expect(
		client.fetchQuery(localSourceQuery(local, "i.png")),
	).rejects.toThrow("isn't text");
	await expect(
		client.fetchQuery(localSourceQuery(local, "big.log")),
	).rejects.toThrow("too large");
});

it("carries the version the app read, for the save to name", async () => {
	bridge({ "a.ts": { text: "let a", truncated: false, version: "v1" } });
	expect(
		await new QueryClient().fetchQuery(localSourceQuery(local, "a.ts")),
	).toEqual({ path: "a.ts", text: "let a", version: "v1" });
});

function writeBridge(
	write: (...args: unknown[]) => Promise<unknown> | unknown,
	changes?: unknown,
) {
	vi.stubGlobal("window", {
		ytimesyDesktop: {
			version: DESKTOP_BRIDGE_VERSION,
			local: {
				listChatFiles: async () => ({ paths: [], truncated: false }),
				readChatFile: async () => ({ text: "", truncated: false }),
				writeChatFile: async (...args: unknown[]) => write(...args),
				...(changes ? { readChatChanges: async () => changes } : {}),
			},
		},
	});
}

it("edits only where the app can write, and saves by folder, chat and relative path", async () => {
	vi.stubGlobal("window", {
		ytimesyDesktop: {
			version: DESKTOP_BRIDGE_VERSION,
			local: { listChatFiles: async () => 0, readChatFile: async () => 0 },
		},
	});
	expect(canEditLocalFiles()).toBe(false);
	const calls: unknown[][] = [];
	writeBridge(async (...args) => {
		calls.push(args);
		return { saved: true, version: "v2" };
	});
	expect(canEditLocalFiles()).toBe(true);
	expect(
		await saveLocalFile(local, "src/a.ts", "x", { version: "v1" }),
	).toEqual({ saved: true, version: "v2" });
	expect(calls).toEqual([
		[local.folder, local.sessionId, "src/a.ts", "x", { version: "v1" }],
	]);
});

it("says a changed file is a conflict, and a refusal in short words", async () => {
	writeBridge(async () => ({ conflict: true, version: "v9" }));
	expect(await saveLocalFile(local, "a.ts", "x", { version: "v1" })).toEqual({
		conflict: true,
		version: "v9",
	});
	writeBridge(async () => {
		throw new Error(
			"Error invoking remote method 'ytimesy:local-write-chat-file': Error: This file isn't text.",
		);
	});
	await expect(
		saveLocalFile(local, "a.ts", "x", { overwrite: true }),
	).rejects.toThrow(new Error("This file isn't text."));
});

it("reads the worktree's uncommitted changes, or none from an older app", async () => {
	const entry = {
		path: "a.ts",
		change: "update",
		additions: 1,
		deletions: 0,
		preview: "p",
	};
	writeBridge(async () => 0, [entry]);
	expect(await new QueryClient().fetchQuery(localChangesQuery(local))).toEqual([
		entry,
	]);
	writeBridge(async () => 0);
	expect(await new QueryClient().fetchQuery(localChangesQuery(local))).toEqual(
		[],
	);
});

it("asks for an app update when the bridge cannot list files", async () => {
	vi.stubGlobal("window", {
		ytimesyDesktop: { version: DESKTOP_BRIDGE_VERSION, local: {} },
	});
	await expect(
		new QueryClient().fetchQuery(localExplorerQuery(local)),
	).rejects.toThrow("Update the ytimesy app");
});
