import { describe, expect, it } from "vitest";
import {
	branchChangedNote,
	branchNamesCollide,
	chatBranchCandidate,
	chatBranchLine,
	chooseChatBranch,
	judgeChatBranch,
	movableChatBranch,
	whyUnusableChatBranch,
} from "./chat-branch";
import { localChatBranch } from "./local-route";

const CHAT = "abcdef12-0000-4000-8000-000000000000";

describe("a chat's branch name", () => {
	it("is made from the chat id alone, in the format every existing chat has", () => {
		expect(chatBranchCandidate(CHAT)).toBe("ytimesy/local-abcdef12");
		expect(localChatBranch(CHAT)).toBe("ytimesy/local-abcdef12");
		// The same every time: no title, text or clock in it.
		expect(chatBranchCandidate(CHAT)).toBe(chatBranchCandidate(CHAT));
	});

	it("never carries a character git or Windows would refuse, whatever the id", () => {
		for (const id of ["a b/c:d*e?f", "../../etc", "ÄÖÜ-😀", "", "   ", "///"]) {
			const name = chatBranchCandidate(id);
			expect(whyUnusableChatBranch(name, { windows: true })).toBeNull();
			expect(name.startsWith("ytimesy/local-")).toBe(true);
		}
	});

	it("takes -2, -3 ... for a name another branch holds", () => {
		expect(chatBranchCandidate(CHAT, 1)).toBe("ytimesy/local-abcdef12-2");
		expect(chatBranchCandidate(CHAT, 2)).toBe("ytimesy/local-abcdef12-3");
		expect(chooseChatBranch(CHAT, ["main"])).toBe("ytimesy/local-abcdef12");
		expect(chooseChatBranch(CHAT, ["ytimesy/local-abcdef12"])).toBe(
			"ytimesy/local-abcdef12-2",
		);
	});

	it("treats a name that differs by case or Unicode form as the same name (macOS, Windows)", () => {
		expect(
			branchNamesCollide("Ytimesy/Local-ABCDEF12", "ytimesy/local-abcdef12"),
		).toBe(true);
		expect(branchNamesCollide("café", "café")).toBe(true);
		expect(chooseChatBranch(CHAT, ["Ytimesy/Local-ABCDEF12"])).toBe(
			"ytimesy/local-abcdef12-2",
		);
	});

	it("sees a file/folder clash: a branch `ytimesy` or `ytimesy/local-abcdef12/x` blocks the name", () => {
		expect(branchNamesCollide("ytimesy", "ytimesy/local-abcdef12")).toBe(true);
		expect(
			branchNamesCollide("ytimesy/local-abcdef12/x", "ytimesy/local-abcdef12"),
		).toBe(true);
		expect(
			branchNamesCollide("ytimesy/local-abcdef12x", "ytimesy/local-abcdef12"),
		).toBe(false);
		// Every candidate sits under `ytimesy/`: nothing is left to choose.
		expect(chooseChatBranch(CHAT, ["ytimesy"])).toBeNull();
	});
});

describe("which branch the chat may work on", () => {
	it("refuses what git refuses, protected names and Windows-hostile ones", () => {
		expect(whyUnusableChatBranch("a b")).toMatch(/not a valid/);
		expect(whyUnusableChatBranch("HEAD")).toMatch(/not a valid/);
		expect(whyUnusableChatBranch("topic.lock")).toMatch(/not a valid/);
		expect(
			whyUnusableChatBranch("main", { protectedBranches: ["main"] }),
		).toMatch(/repository's own branch/);
		expect(whyUnusableChatBranch("feature/aux", { windows: true })).toMatch(
			/Windows reserves/,
		);
		expect(whyUnusableChatBranch("feature/aux")).toBeNull();
		expect(whyUnusableChatBranch("feature/a|b", { windows: true })).toMatch(
			/Windows/,
		);
	});

	it("lets a computer's chat move to the cloud on its own name, a followed branch, never a default", () => {
		expect(movableChatBranch(CHAT, "ytimesy/local-abcdef12")).toBe(true);
		expect(movableChatBranch(CHAT, "ytimesy/local-abcdef12-2")).toBe(true);
		expect(movableChatBranch(CHAT, "feature/refactor")).toBe(true);
		expect(movableChatBranch(CHAT, "main")).toBe(false);
		expect(movableChatBranch(CHAT, "master")).toBe(false);
		expect(movableChatBranch(CHAT, "bad name")).toBe(false);
		expect(movableChatBranch(CHAT, "ytimesy/local-ytimesy-ag-writer1")).toBe(
			false,
		);
	});
});

describe("judging the branch the worktree is on against the one recorded", () => {
	const recorded = "ytimesy/local-abcdef12";
	const base = { recorded, protectedBranches: ["main"] };

	it("is quiet when nothing changed", () => {
		expect(
			judgeChatBranch({ ...base, actual: { kind: "branch", name: recorded } }),
		).toEqual({ kind: "same" });
	});

	it("follows a rename or a switch to another ordinary branch", () => {
		expect(
			judgeChatBranch({
				...base,
				actual: { kind: "branch", name: "feature/x" },
			}),
		).toEqual({ kind: "follow", from: recorded, to: "feature/x" });
	});

	it("puts the worktree back from the default branch, a detached HEAD or another chat's branch", () => {
		for (const actual of [
			{ kind: "branch", name: "main" },
			{ kind: "detached", head: "a".repeat(40) },
			{ kind: "unreadable" },
			{ kind: "branch", name: "ytimesy/local-99999999" },
		] as const) {
			const verdict = judgeChatBranch({
				...base,
				actual,
				heldByOthers: ["ytimesy/local-99999999"],
			});
			expect(verdict).toMatchObject({ kind: "restore", to: recorded });
		}
	});
});

describe("what the agent is told", () => {
	it("names the branch exactly as recorded", () => {
		expect(chatBranchLine("ytimesy/local-abcdef12")).toContain(
			"`ytimesy/local-abcdef12`",
		);
	});

	it("says each kind of change in one line", () => {
		const notes = [
			branchChangedNote({ kind: "followed", from: "a/b", to: "c/d" }),
			branchChangedNote({
				kind: "restored",
				to: "a/b",
				reason: "HEAD is detached",
			}),
			branchChangedNote({ kind: "recreated", to: "a/b" }),
			branchChangedNote({ kind: "created", to: "a/b-2" }),
		];
		for (const note of notes) {
			expect(note.startsWith("Git: ")).toBe(true);
			expect(note.includes("\n")).toBe(false);
			expect(note.length).toBeLessThan(260);
		}
		expect(notes[0]).toContain("`a/b` to `c/d`");
	});
});
