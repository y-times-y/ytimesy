import { describe, expect, it } from "vitest";
import {
	type ChooseChatFolderDeps,
	chatFolderStatus,
	chooseChatFolder,
} from "./choose-chat-folder.ts";

const RECORDED = "/old/place/app";
const PICKED = "/new/place/app";

function deps(overrides: Partial<ChooseChatFolderDeps> = {}) {
	const added: string[] = [];
	const aliases: [string, string][] = [];
	const asked: string[] = [];
	const base: ChooseChatFolderDeps = {
		recordedFolder: RECORDED,
		repository: "acme/app",
		pick: async () => PICKED,
		check: (folder) => ({ ok: true, folder }),
		repositoryOf: async () => "acme/app",
		rootCommits: async () => ["aaa"],
		exists: () => false,
		confirm: async (folder) => {
			asked.push(folder);
			return true;
		},
		addFolder: (folder) => {
			added.push(folder);
			return folder;
		},
		addAlias: (recorded, picked) => {
			aliases.push([recorded, picked]);
		},
	};
	return { deps: { ...base, ...overrides }, added, aliases, asked };
}

describe("choosing a chat's folder again", () => {
	it("allows the folder of the same repository without asking, and remembers it for the chat", async () => {
		const run = deps();
		expect(await chooseChatFolder(run.deps)).toEqual({
			status: "allowed",
			folder: PICKED,
			verified: "repository",
		});
		expect(run.added).toEqual([PICKED]);
		expect(run.aliases).toEqual([[RECORDED, PICKED]]);
		expect(run.asked).toEqual([]);
	});

	it("refuses a different repository and allows nothing", async () => {
		const run = deps({ repositoryOf: async () => "acme/other" });
		const result = await chooseChatFolder(run.deps);
		expect(result).toMatchObject({
			status: "refused",
			reason: "different-repository",
		});
		expect(JSON.stringify(result)).toContain("acme/app");
		expect(run.added).toEqual([]);
		expect(run.aliases).toEqual([]);
	});

	it("does nothing when the dialog is closed", async () => {
		const run = deps({ pick: async () => undefined });
		expect(await chooseChatFolder(run.deps)).toEqual({ status: "canceled" });
		expect(run.added).toEqual([]);
	});

	it("refuses a folder that is too broad or cannot be opened", async () => {
		const run = deps({
			check: () => ({
				ok: false,
				reason: "home",
				message: "Your home folder is too broad to work in.",
			}),
		});
		expect(await chooseChatFolder(run.deps)).toMatchObject({
			status: "refused",
			reason: "home",
		});
		expect(run.added).toEqual([]);
	});

	it("with no repository on record, compares the recorded folder's repository when it is still there", async () => {
		const same = deps({
			repository: null,
			exists: () => true,
			repositoryOf: async () => "acme/app",
		});
		expect(await chooseChatFolder(same.deps)).toMatchObject({
			status: "allowed",
			verified: "repository",
		});
		const other = deps({
			repository: null,
			exists: () => true,
			repositoryOf: async (folder) =>
				folder === RECORDED ? "acme/app" : "acme/other",
		});
		expect(await chooseChatFolder(other.deps)).toMatchObject({
			status: "refused",
			reason: "different-repository",
		});
		expect(other.added).toEqual([]);
	});

	it("falls back to the first commit when there is no GitHub remote to compare", async () => {
		const roots: Record<string, string[]> = {
			[RECORDED]: ["root1"],
			[PICKED]: ["root1"],
		};
		const same = deps({
			repository: null,
			exists: () => true,
			repositoryOf: async () => null,
			rootCommits: async (folder) => roots[folder] ?? [],
		});
		expect(await chooseChatFolder(same.deps)).toMatchObject({
			status: "allowed",
			verified: "history",
		});
		roots[PICKED] = ["root2"];
		const other = deps({
			repository: null,
			exists: () => true,
			repositoryOf: async () => null,
			rootCommits: async (folder) => roots[folder] ?? [],
		});
		expect(await chooseChatFolder(other.deps)).toMatchObject({
			status: "refused",
			reason: "different-repository",
		});
	});

	it("when it cannot verify, shows the chosen path and asks once; no answer yes means nothing is allowed", async () => {
		const yes = deps({
			repository: null,
			repositoryOf: async () => null,
		});
		expect(await chooseChatFolder(yes.deps)).toMatchObject({
			status: "allowed",
			verified: "confirmed",
		});
		expect(yes.asked).toEqual([PICKED]);
		const no = deps({
			repository: null,
			repositoryOf: async () => null,
			confirm: async () => false,
		});
		expect(await chooseChatFolder(no.deps)).toEqual({ status: "canceled" });
		expect(no.added).toEqual([]);
		expect(no.aliases).toEqual([]);
	});

	it("a repository on record that the chosen folder has no GitHub remote for is asked about, not refused", async () => {
		const run = deps({ repositoryOf: async () => null });
		expect(await chooseChatFolder(run.deps)).toMatchObject({
			status: "allowed",
			verified: "confirmed",
		});
		expect(run.asked).toEqual([PICKED]);
	});
});

describe("what the page is told about a chat's folder", () => {
	it("says allowed, not picked, or gone", () => {
		expect(
			chatFolderStatus(
				"/a",
				() => "/a",
				() => true,
			),
		).toBe("allowed");
		expect(
			chatFolderStatus(
				"/a",
				() => null,
				() => true,
			),
		).toBe("not-picked");
		expect(
			chatFolderStatus(
				"/a",
				() => null,
				() => false,
			),
		).toBe("gone");
	});

	it("never calls the server's opaque folder id gone: it only is not set up", () => {
		expect(
			chatFolderStatus(
				"folder:cf1bc40f9ed3de04aaa5dbc4",
				() => null,
				() => false,
			),
		).toBe("not-picked");
	});
});
