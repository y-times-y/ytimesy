import { QueryClient } from "@tanstack/react-query";
import { afterEach, expect, it, vi } from "vitest";
import { DESKTOP_BRIDGE_VERSION } from "#/domain/desktop-bridge";
import { localExplorerQuery, localSourceQuery } from "./local-chat-files";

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

it("asks for an app update when the bridge cannot list files", async () => {
	vi.stubGlobal("window", {
		ytimesyDesktop: { version: DESKTOP_BRIDGE_VERSION, local: {} },
	});
	await expect(
		new QueryClient().fetchQuery(localExplorerQuery(local)),
	).rejects.toThrow("Update the ytimesy app");
});
