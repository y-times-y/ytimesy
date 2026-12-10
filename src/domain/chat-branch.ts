import {
	isGeneratedSessionBranch,
	isValidBranchName,
	SESSION_BRANCH_MAX_LENGTH,
} from "./session-branch";

/**
 * A chat's git branch, decided once and then only observed.
 *
 * The name is made from the chat's id before the first agent turn starts
 * (never from the title, the prompt or the time), recorded with the chat,
 * and told to the agent as exactly that name. Afterwards the app only
 * compares what git says with what is recorded, at a turn's boundary and
 * before a commit or push: `judgeChatBranch` decides whether a difference is
 * followed (the agent or the user moved the chat to a branch that is fine),
 * undone (it would break the chat's push rules) or refused, and
 * `branchChangedNote` is the one line the agent is told about it.
 *
 * Pure: the git calls live with the callers (device-workspace.ts for a
 * computer, turn-commit.ts for a VM).
 */

const LOCAL_PREFIX = "ytimesy/local-";
const MAX_ATTEMPTS = 12;

/** The part of a chat id a name carries: git-safe, lower-case-stable, never empty. */
function shortId(chatId: string): string {
	const head = chatId.trim().slice(0, 8);
	if (/^[A-Za-z0-9]+(-[A-Za-z0-9]+)*$/.test(head)) return head;
	const cleaned = head.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
	return cleaned || "chat";
}

/**
 * The names a chat on a computer may take, in order: `ytimesy/local-<8>`
 * (the format every existing chat has), then `-2`, `-3`, ... when that one
 * is held by a branch that is not this chat's.
 */
export function chatBranchCandidate(chatId: string, attempt = 0): string {
	const base = `${LOCAL_PREFIX}${shortId(chatId)}`;
	const step = Math.max(0, Math.floor(attempt));
	return step === 0 ? base : `${base}-${(step + 1).toString(36)}`;
}

/** Names compared as a file system would: case, Unicode form and trailing dots do not tell two names apart. */
function folded(name: string): string {
	return name.normalize("NFC").toLowerCase();
}

/**
 * Whether two branch names cannot both exist: equal on a case-insensitive
 * file system (macOS, Windows: `Ytimesy/x` and `ytimesy/x`), or one is a
 * folder of the other (`ytimesy` and `ytimesy/x`: git keeps a ref as a file).
 */
export function branchNamesCollide(a: string, b: string): boolean {
	const left = folded(a);
	const right = folded(b);
	return (
		left === right ||
		left.startsWith(`${right}/`) ||
		right.startsWith(`${left}/`)
	);
}

/** The first of the chat's candidate names that no existing branch collides with, or null. */
export function chooseChatBranch(
	chatId: string,
	existing: Iterable<string>,
): string | null {
	const names = [...existing];
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
		const candidate = chatBranchCandidate(chatId, attempt);
		if (!names.some((name) => branchNamesCollide(name, candidate)))
			return candidate;
	}
	return null;
}

/** What `HEAD` of the chat's worktree is. */
export type BranchState =
	| { readonly kind: "branch"; readonly name: string }
	| { readonly kind: "detached"; readonly head?: string }
	| { readonly kind: "unreadable" };

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A name the chat may work on, or why not (shown to the person and told to the agent). */
export function whyUnusableChatBranch(
	name: string,
	rules: {
		/** The repository's default branch, the chat's base and every protected name. */
		readonly protectedBranches?: readonly string[];
		readonly windows?: boolean;
	} = {},
): string | null {
	if (!isValidBranchName(name)) return `${name} is not a valid branch name`;
	if (name.length > SESSION_BRANCH_MAX_LENGTH * 6)
		return `${name} is too long for a branch name`;
	if ((rules.protectedBranches ?? []).some((branch) => branch.trim() === name))
		return `${name} is the repository's own branch, not this chat's`;
	if (rules.windows) {
		if (/["<>|]/.test(name) || /[ .]$/.test(name))
			return `${name} has a character Windows cannot keep in a file name`;
		if (name.split("/").some((part) => WINDOWS_RESERVED.test(part)))
			return `${name} uses a name Windows reserves`;
	}
	return null;
}

export type BranchJudgement =
	| { readonly kind: "same" }
	/** Record `to` as the chat's branch; tell the agent. */
	| {
			readonly kind: "follow";
			readonly from: string;
			readonly to: string;
	  }
	/** Put the worktree back on `to` (the recorded branch); tell the agent why. */
	| {
			readonly kind: "restore";
			readonly to: string;
			readonly reason: string;
			readonly actual: BranchState;
	  };

/**
 * Compares the recorded branch with what git says. A different branch is
 * followed (the new name becomes the truth) unless it breaks the chat's
 * rules: it is a protected branch, an invalid name, or another chat's own
 * branch; a detached or unreadable HEAD is always put back.
 */
export function judgeChatBranch(input: {
	readonly recorded: string;
	readonly actual: BranchState;
	readonly protectedBranches?: readonly string[];
	/** Branches other chats of the repository own. */
	readonly heldByOthers?: readonly string[];
	readonly windows?: boolean;
}): BranchJudgement {
	const { recorded, actual } = input;
	if (actual.kind === "detached")
		return {
			kind: "restore",
			to: recorded,
			actual,
			reason: "HEAD is detached",
		};
	if (actual.kind === "unreadable")
		return {
			kind: "restore",
			to: recorded,
			actual,
			reason: "the branch could not be read",
		};
	if (actual.name === recorded) return { kind: "same" };
	const unusable = whyUnusableChatBranch(actual.name, {
		protectedBranches: input.protectedBranches,
		windows: input.windows,
	});
	if (unusable)
		return { kind: "restore", to: recorded, actual, reason: unusable };
	if ((input.heldByOthers ?? []).includes(actual.name))
		return {
			kind: "restore",
			to: recorded,
			actual,
			reason: `${actual.name} belongs to another chat`,
		};
	return { kind: "follow", from: recorded, to: actual.name };
}

/** The line that tells the agent which branch is the chat's, every turn. */
export function chatBranchLine(branch: string): string {
	return `Git: this chat's branch is \`${branch}\`. Commit on it; do not rename it or switch to another branch.`;
}

/** The one line the agent is told when the branch changed between its turns (or under it). */
export function branchChangedNote(input: {
	readonly kind: "followed" | "restored" | "created" | "recreated";
	readonly from?: string;
	readonly to: string;
	readonly reason?: string;
}): string {
	switch (input.kind) {
		case "followed":
			return `Git: this chat's branch changed from \`${input.from}\` to \`${input.to}\`; \`${input.to}\` is the chat's branch now. Commit on it.`;
		case "restored":
			return `Git: the worktree was not on this chat's branch (${input.reason ?? "it was moved"}), so it is back on \`${input.to}\`. Commit on it.`;
		case "recreated":
			return `Git: this chat's branch \`${input.to}\` was missing, so it was made again from the repository's current HEAD. Work that was only on the old branch is not on it.`;
		case "created":
			return `Git: another branch already had this chat's usual name, so its branch is \`${input.to}\`. Commit on it.`;
	}
}

/** A chat branch this app generated (as opposed to one the person or the agent named). */
export function isChatOwnedBranch(branch: string): boolean {
	return isGeneratedSessionBranch(branch) && branch.includes("/");
}

/**
 * Whether a computer's chat may move to the cloud on this branch: its own
 * name (any of the candidates it could have got) or a branch the agent or
 * the person moved it to, as long as it is a valid name and not a default
 * branch. The server checks it again; the computer pushed exactly it.
 */
export function movableChatBranch(chatId: string, branch: string): boolean {
	for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++)
		if (chatBranchCandidate(chatId, attempt) === branch) return true;
	return (
		!whyUnusableChatBranch(branch, {
			protectedBranches: ["main", "master", "trunk"],
		}) && !branch.startsWith("ytimesy/local-ytimesy-ag-")
	);
}
