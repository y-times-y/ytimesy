import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import {
	type BranchState,
	branchChangedNote,
	chooseChatBranch,
	judgeChatBranch,
	whyUnusableChatBranch,
} from "../../domain/chat-branch";
import { isPersonsMessage } from "../../domain/child-task-activity";
import { shortenPatch } from "../../domain/diff-shorten";
import {
	FOLDER_ACCESS_ERROR,
	FOLDER_ACCESS_MESSAGE,
	FOLDER_LOOK_CODES,
	FOLDER_SLOW_MESSAGE,
	FOLDER_STOPPED_ERROR,
	FOLDER_STOPPED_MESSAGE,
	FOLDER_UNOPENED_MESSAGE,
	type FolderAccess,
} from "../../domain/folder-access";
import { localChatBranch } from "../../domain/local-route";
import {
	localCommitIdentity,
	parseCommitAuthor,
	withManagedTrailer,
} from "../../domain/managed-git-bot";
import type { PublicationAuthor } from "../../domain/publication";
import type { FileChangeEntry } from "../../domain/session-item";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import type { deferredApiTurnWorkspace } from "../services/api-turn-workspace";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { carryNotice, carryUncommittedChanges } from "./carry-uncommitted";
import type { LocalCommit } from "./device-turn-ports";
import { checkFolderAccess, folderOpenedBefore } from "./folder-access";
import { noteFolderCheck } from "./local-failure-sink";
import { takeHelperFork } from "./local-helper-forks";
import {
	localWorkspaceDirectory,
	localWorkspaceId,
} from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";
import { shareInstalledDependencies } from "./worktree-dependencies";

/**
 * A local chat's workspace (docs/local-execution.md): a git worktree of the
 * user's repository, one per chat, on the chat's own branch, next to the
 * repository in `.ytimesy-worktrees/`. The user's own checkout (its files,
 * index and branch) is never touched, and two chats never share files.
 */

export class LocalFolderRefused extends DeviceWorkspaceFailure {
	constructor(message: string) {
		super(message);
		this.name = "LocalFolderRefused";
	}
}

/** A git call that did not answer within its bound (a folder waiting on an OS permission prompt, say). */
export class GitTimedOut extends Error {
	constructor(readonly args: readonly string[]) {
		super(`git ${args[0] ?? ""} did not answer in time`);
		this.name = "GitTimedOut";
	}
}

/** A project folder the OS has not let this app open (yet): shown as a short, actionable line. */
export class FolderAccessBlocked extends LocalFolderRefused {
	constructor(cause?: unknown) {
		super(FOLDER_ACCESS_MESSAGE);
		this.name = FOLDER_ACCESS_ERROR;
		if (cause !== undefined) this.cause = cause;
	}
}

/** A folder this app had open that the system now refuses. */
export class FolderAccessStopped extends LocalFolderRefused {
	constructor(cause?: unknown) {
		super(FOLDER_STOPPED_MESSAGE);
		this.name = FOLDER_STOPPED_ERROR;
		if (cause !== undefined) this.cause = cause;
	}
}

/** A folder, or its git, that could not be opened for a reason that is no permission. */
export class FolderUnopened extends LocalFolderRefused {
	constructor(cause?: unknown) {
		super(FOLDER_UNOPENED_MESSAGE);
		this.name = "FolderUnopened";
		if (cause !== undefined) this.cause = cause;
	}
}

/** A project folder this app may open, on a computer too busy to answer. */
export class FolderTooSlow extends LocalFolderRefused {
	constructor(cause?: unknown) {
		super(FOLDER_SLOW_MESSAGE);
		this.name = "FolderTooSlow";
		if (cause !== undefined) this.cause = cause;
	}
}

/** Local git calls that only read or write the folder: they answer in well under this. */
export const GIT_TIMEOUT_MS = 30_000;
/** Network calls (fetch, push, ls-remote, clone) may take longer. */
export const GIT_NETWORK_TIMEOUT_MS = 120_000;
const NETWORK_GIT = new Set(["fetch", "push", "ls-remote", "clone", "pull"]);

function gitTimeoutMs(args: readonly string[], env: NodeJS.ProcessEnv) {
	const override = Number(env.YTIMESY_GIT_TIMEOUT_MS);
	if (Number.isFinite(override) && override > 0) return override;
	return NETWORK_GIT.has(args[0] ?? "")
		? GIT_NETWORK_TIMEOUT_MS
		: GIT_TIMEOUT_MS;
}

/**
 * Runs git in a folder with a bound. A process stuck in the kernel (a folder
 * behind the macOS privacy prompt hangs getcwd) may never close, so the bound
 * rejects on its own timer and kills the child, rather than waiting for it.
 */
export async function git(
	cwd: string,
	args: readonly string[],
	env?: NodeJS.ProcessEnv,
) {
	const environment = env ?? process.env;
	const timeoutMs = gitTimeoutMs(args, environment);
	return new Promise<string>((resolve, reject) => {
		let settled = false;
		const finish = (action: () => void) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			action();
		};
		const child = execFile(
			"git",
			[...args],
			{
				cwd,
				env: environment,
				maxBuffer: 16 * 1024 * 1024,
				windowsHide: true,
			},
			(error, stdout, stderr) => {
				// As util.promisify(execFile) rejects: the output rides on the error.
				if (error)
					finish(() =>
						reject(
							Object.assign(error, {
								stdout: String(stdout),
								stderr: String(stderr),
							}),
						),
					);
				else finish(() => resolve(String(stdout).trim()));
			},
		);
		const timer = setTimeout(() => {
			finish(() => reject(new GitTimedOut(args)));
			try {
				child.kill("SIGKILL");
			} catch {
				// Already gone.
			}
		}, timeoutMs);
		timer.unref?.();
	});
}

/**
 * Before a turn touches a project folder: opens it within a bound, so a folder
 * waiting on the OS permission prompt is named at once instead of stalling the
 * turn. A folder that is gone is left to the workspace's own message.
 */
export async function assertFolderAccess(
	folder: string,
	check: (folder: string) => Promise<FolderAccess> = checkFolderAccess,
) {
	const access = await check(folder);
	if (access.ok || access.reason === "missing") return;
	const cause = `folder check: ${access.reason}`;
	if (access.reason === "slow") throw new FolderTooSlow(cause);
	if (access.reason === "stopped") throw new FolderAccessStopped(cause);
	if (access.reason === "failed") throw new FolderUnopened(cause);
	throw new FolderAccessBlocked(cause);
}

/** Whether git never ran: the computer could not start it (git not installed, or a refused folder, is not that). */
function gitCouldNotStart(error: unknown) {
	const code = (error as { code?: unknown } | null)?.code;
	return (
		typeof code === "string" &&
		/^E[A-Z0-9]+$/.test(code) &&
		!["ENOENT", "EACCES", "EPERM"].includes(code)
	);
}

export type ChatWorktree = {
	/** The user's repository (its work tree root). */
	readonly repository: string;
	readonly directory: string;
	/** The chat's branch: the recorded one, never recomputed. */
	readonly branch: string;
	/** One line for the agent when its branch is not what it was told (changed, put back, made fresh). */
	readonly branchNote?: string;
	/** Set when this turn made the folder a git repository (shown once in the chat). */
	readonly gitSetupNotice?: string;
	/**
	 * The folder is no git repository and stays none: the chat works in the
	 * folder itself (`repository` and `directory` are the folder, `branch` is
	 * empty), with no worktree, branch, commit or push guard.
	 */
	readonly inPlace?: true;
};

/** The one line said once, in the chat, for a folder worked in place. */
export const NO_GIT_NOTICE = "No git here, so changes are not tracked.";

/** What the agent needs to set git up in a folder that is not a repository. */
export type GitSetupOptions = {
	/** The device's allowed-folder check (the folders the user picked). */
	readonly allowed: (folder: string) => boolean;
	/** The user sent GIT_SETUP_CONFIRMATION (no longer asked for): lifts the size limits of a folder with no project files. */
	readonly confirmed: boolean;
	/** This is the chat's first turn (the in-place notice is said once). Default: yes. */
	readonly firstTurn?: boolean;
	/** The user's connected GitHub identity, when the server has one (the first commit's author). */
	readonly commitAuthor?: LocalCommitAuthor;
	/** The chat continues a coding agent's session: its folder's uncommitted work is carried into a new worktree. */
	readonly carryUncommitted?: boolean;
};

/** Whether the chat's history holds at most one user message (this turn's own). */
export async function isFirstUserTurn(session: {
	history?: () => Promise<{ messages: unknown }>;
}) {
	const history = await session.history?.().catch(() => undefined);
	const messages = Array.isArray(history?.messages) ? history.messages : [];
	return (
		messages.filter(
			(message) => (message as { role?: string })?.role === "user",
		).length <= 1
	);
}

/** The connected GitHub identity the server delivers over the turn's port (name and email only). */
export function portCommitAuthor(session: {
	port(op: "deviceCommitAuthor", args: Record<string, never>): Promise<unknown>;
}): LocalCommitAuthor {
	return async () =>
		parseCommitAuthor(
			((await session.port("deviceCommitAuthor", {})) as { author?: unknown })
				?.author,
		);
}

/** The message that lets a large folder be set up (compared trimmed, any case, ignoring a final full stop). */
export const GIT_SETUP_CONFIRMATION = "confirm git setup";

export function isGitSetupConfirmation(text: string) {
	return (
		text
			.trim()
			.replace(/[.!\s]+$/, "")
			.toLowerCase() === GIT_SETUP_CONFIRMATION
	);
}

const SETUP_MAX_FILES = 2000;
const SETUP_MAX_FILE_BYTES = 50 * 1024 * 1024;
const SETUP_MAX_TOTAL_BYTES = 500 * 1024 * 1024;
const PROJECT_MAX_FILES = 20000;
const PROJECT_MAX_TOTAL_BYTES = 2 * 1024 * 1024 * 1024;
const NO_NODE_MODULES = [":(exclude,glob)**/node_modules/**"];

const PERSONAL_FOLDERS_POSIX = [
	"Downloads",
	"Desktop",
	"Documents",
	"Movies",
	"Music",
	"Pictures",
	"Public",
];
const PERSONAL_FOLDERS_WINDOWS = [
	"Downloads",
	"Desktop",
	"Documents",
	"Pictures",
	"Videos",
	"Music",
];

/** True for a folder that is exactly one of the user's personal folders, directly under home. */
export function isPersonalFolder(folder: string, homes: readonly string[]) {
	const names =
		process.platform === "win32"
			? PERSONAL_FOLDERS_WINDOWS
			: PERSONAL_FOLDERS_POSIX;
	return homes.some((home) =>
		names.some((name) => sameDirectory(folder, path.join(home, name))),
	);
}

const PROJECT_MARKERS = [
	"package.json",
	"pyproject.toml",
	"setup.py",
	"requirements.txt",
	"Cargo.toml",
	"go.mod",
	"pom.xml",
	"build.gradle",
	"build.gradle.kts",
	"Gemfile",
	"composer.json",
	"Package.swift",
	"CMakeLists.txt",
	"Makefile",
	"deno.json",
	"mix.exs",
	"pubspec.yaml",
	"tsconfig.json",
];
const PROJECT_MARKER_SUFFIXES = [".xcodeproj", ".sln", ".csproj"];

/** True when the folder's root holds a project marker file or entry. */
export function hasProjectMarker(folder: string) {
	let entries: string[];
	try {
		entries = fs.readdirSync(folder);
	} catch {
		return false;
	}
	return entries.some(
		(entry) =>
			PROJECT_MARKERS.includes(entry) ||
			PROJECT_MARKER_SUFFIXES.some((suffix) => entry.endsWith(suffix)),
	);
}

/** Build and cache folders a new project repository leaves out (written to .git/info/exclude). */
const DEFAULT_PROJECT_EXCLUDES = [
	"node_modules",
	".venv",
	"venv",
	"__pycache__",
	"dist",
	"build",
	"target",
	".next",
	".cache",
	".turbo",
	".gradle",
];

/**
 * Files that hold secrets are never committed by the app: a turn's commit and a
 * new repository's first commit leave them in the folder (a person who wants
 * one tracked commits it themselves). `.env.example` style templates stay.
 */
const NO_SECRET_FILES = [
	":(exclude,glob)**/.env",
	":(exclude,glob)**/.env.local",
	":(exclude,glob)**/.env.*.local",
	":(exclude,glob)**/.env.development",
	":(exclude,glob)**/.env.production",
	":(exclude,glob)**/.env.staging",
	":(exclude,glob)**/.env.test",
	":(exclude,glob)**/*.pem",
	":(exclude,glob)**/*.key",
	":(exclude,glob)**/id_rsa",
	":(exclude,glob)**/id_ed25519",
];

/**
 * What `git add` would take from a new repository: a reason it is over the
 * limits, or null. A project folder has higher limits and leaves files over
 * 50 MB out instead of refusing (their paths come back in `leftOut`).
 */
async function largeFolderReason(
	folder: string,
	project: boolean,
	env?: NodeJS.ProcessEnv,
): Promise<{ reason: string | null; leftOut: string[] }> {
	const listed = await git(
		folder,
		[
			"ls-files",
			"-z",
			"--others",
			"--exclude-standard",
			"--",
			".",
			...NO_NODE_MODULES,
		],
		env,
	);
	const files = listed.split("\0").filter(Boolean);
	const maxFiles = project ? PROJECT_MAX_FILES : SETUP_MAX_FILES;
	const maxTotal = project ? PROJECT_MAX_TOTAL_BYTES : SETUP_MAX_TOTAL_BYTES;
	const leftOut: string[] = [];
	if (files.length > maxFiles)
		return { reason: `over ${maxFiles} files`, leftOut };
	let total = 0;
	for (const file of files) {
		const size = fs.lstatSync(path.join(folder, file), {
			throwIfNoEntry: false,
		})?.size;
		if (!size) continue;
		if (size > SETUP_MAX_FILE_BYTES) {
			if (project) {
				leftOut.push(file);
				continue;
			}
			return { reason: "a file over 50 MB", leftOut };
		}
		total += size;
	}
	return {
		reason:
			total > maxTotal
				? project
					? "over 2 GB in total"
					: "over 500 MB in total"
				: null,
		leftOut,
	};
}

function gitDetail(error: unknown) {
	const detail = (error as { stderr?: string }).stderr?.trim();
	return detail ? (detail.split("\n").at(-1) ?? "") : "git failed";
}

/**
 * A local chat in a folder that is no git repository: `git init` and one
 * first commit (what .gitignore allows, never node_modules or .git), with the
 * person's own git identity or, lacking one, the fallback for this commit
 * only (nothing is written to any config). Refuses the home folder, the
 * filesystem root and folders the user did not pick. Returns null (no git:
 * the chat works in the folder in place) for a personal folder and for a
 * large folder with no project files. What this made is removed when it cannot finish,
 * so a re-send starts clean. Only the folder's own name is ever reported.
 */
async function setUpGit(
	folder: string,
	options: GitSetupOptions,
	env?: NodeJS.ProcessEnv,
): Promise<string | null> {
	const name = path.basename(folder) || folder;
	if (!options.allowed(folder))
		throw new LocalFolderRefused(
			"This computer did not pick this chat's folder. Start local chats from the desktop app on this computer.",
		);
	const resolved = path.resolve(folder);
	if (resolved === path.parse(resolved).root)
		throw new LocalFolderRefused(
			"I will not set up git at the root of the file system. Pick a project folder.",
		);
	const homes = [env?.HOME, env?.USERPROFILE, os.homedir()].filter(
		(home): home is string => Boolean(home),
	);
	if (homes.some((home) => sameDirectory(folder, home)))
		throw new LocalFolderRefused(
			"I will not set up git in your home folder. Pick a project folder.",
		);
	if (isPersonalFolder(folder, homes)) return null;
	// An existing .git that git cannot read is the person's to fix.
	if (fs.existsSync(path.join(folder, ".git")))
		throw new LocalFolderRefused(
			`${name} has a .git that git cannot use here. Fix or remove it, then send again.`,
		);
	await git(folder, ["init", "--quiet"], env).catch((error) => {
		throw new LocalFolderRefused(
			`Could not run git init in ${name}: ${gitDetail(error)}`,
		);
	});
	const undo = () =>
		fs.rmSync(path.join(folder, ".git"), { recursive: true, force: true });
	const left = await firstCommit(folder, options, undo, env);
	return left === null
		? null
		: `This folder (${name}) was not a git repository, so I set one up here (git init and a first commit).${left}`;
}

const firstCommits = new Map<string, Promise<unknown>>();
/** Chats that start together in one new repository take turns: the first makes the commit, the others find it. */
async function oneAtATime<T>(repository: string, run: () => Promise<T>) {
	const turn = (firstCommits.get(repository) ?? Promise.resolve())
		.catch(() => undefined)
		.then(run);
	firstCommits.set(repository, turn);
	try {
		return await turn;
	} finally {
		if (firstCommits.get(repository) === turn) firstCommits.delete(repository);
	}
}

/** Whether a repository has no commit at all: HEAD names a branch not born yet, and nothing else is there. */
async function hasNoCommits(repository: string, env?: NodeJS.ProcessEnv) {
	try {
		await git(repository, ["symbolic-ref", "--quiet", "HEAD"], env);
		return (
			(await git(repository, ["rev-list", "--all", "--max-count=1"], env)) ===
			""
		);
	} catch {
		return false;
	}
}

const needsCommit = (name: string, why = "") =>
	new LocalFolderRefused(
		`This project has no commit to start from yet${why}. Make one commit in ${name}, then send again.`,
	);

/**
 * The first commit of a repository the person made themselves and has not
 * committed in yet (`git init` in a new project), under the same rules as
 * setUpGit. It is their repository: nothing in it is ever removed, and their
 * index and exclude file are put back when the commit cannot be made.
 */
async function commitFirst(
	repository: string,
	options: GitSetupOptions,
	env?: NodeJS.ProcessEnv,
): Promise<string> {
	const name = path.basename(repository) || repository;
	if (!options.allowed(repository))
		throw new LocalFolderRefused(
			"This computer did not pick this chat's folder. Start local chats from the desktop app on this computer.",
		);
	const homes = [env?.HOME, env?.USERPROFILE, os.homedir()].filter(
		(home): home is string => Boolean(home),
	);
	if (
		repository === path.parse(repository).root ||
		homes.some((home) => sameDirectory(repository, home)) ||
		isPersonalFolder(repository, homes)
	)
		throw needsCommit(name);
	const kept = await Promise.all(
		["index", "info/exclude"].map(async (file) => {
			const at = path.resolve(
				repository,
				await git(repository, ["rev-parse", "--git-path", file], env),
			);
			return { at, was: fs.existsSync(at) ? fs.readFileSync(at) : null };
		}),
	);
	const undo = () => {
		for (const { at, was } of kept)
			if (was) fs.writeFileSync(at, was);
			else fs.rmSync(at, { force: true });
	};
	let left: string | null;
	try {
		left = await firstCommit(repository, options, undo, env);
	} catch (error) {
		console.warn("The first commit could not be made here.", {
			detail: gitDetail(error),
		});
		throw needsCommit(name, ", and I could not make the first one");
	}
	if (left === null)
		throw needsCommit(name, ", and it is too large for me to make one");
	return `This folder (${name}) had no commits yet, so I made the first one.${left}`;
}

/**
 * Commits what a folder holds as its repository's first commit. Returns what
 * to add to the notice about files left out, or null (after `undo`) for a
 * large folder with no project files. `undo` also runs when it fails.
 */
async function firstCommit(
	folder: string,
	options: GitSetupOptions,
	undo: () => void,
	env?: NodeJS.ProcessEnv,
): Promise<string | null> {
	const name = path.basename(folder) || folder;
	let largeLeftOut = 0;
	try {
		const project = hasProjectMarker(folder);
		if (project) {
			const exclude = path.resolve(
				folder,
				await git(folder, ["rev-parse", "--git-path", "info/exclude"], env),
			);
			fs.mkdirSync(path.dirname(exclude), { recursive: true });
			fs.appendFileSync(
				exclude,
				`\n# Set up by ytimesy\n${DEFAULT_PROJECT_EXCLUDES.join("\n")}\n`,
			);
		}
		let leftOut: string[] = [];
		if (project || !options.confirmed) {
			const checked = await largeFolderReason(folder, project, env);
			leftOut = checked.leftOut;
			if (checked.reason && !project) {
				undo();
				return null;
			}
			if (checked.reason)
				throw new LocalFolderRefused(
					`${name} is very large (${checked.reason}). Add a .gitignore for build output and try again.`,
				);
		}
		await git(
			folder,
			[
				"add",
				"-A",
				"--",
				".",
				...NO_NODE_MODULES,
				...NO_SECRET_FILES,
				...leftOut.map((file) => `:(exclude,literal)${file}`),
			],
			env,
		);
		largeLeftOut = leftOut.length;
		await attributedCommit(
			folder,
			env,
			options.commitAuthor,
			"Initial commit (set up by ytimesy)",
			["--allow-empty"],
		);
	} catch (error) {
		undo();
		if (error instanceof LocalFolderRefused) throw error;
		throw new LocalFolderRefused(
			`Could not set up git in ${name}: ${gitDetail(error)}`,
		);
	}
	return largeLeftOut > 0
		? ` ${largeLeftOut} large ${largeLeftOut === 1 ? "file was" : "files were"} left out of the first commit.`
		: "";
}

/**
 * Where a computer remembers each chat's branch (the desktop app's local
 * store: sealed, on this computer only). The name is decided once, before
 * the chat's first turn, and written here before the worktree is made.
 * Without it (no local store) the worktree itself is the record.
 */
export type ChatBranchRecord = {
	recorded(chatId: string): string | null;
	/** Records the branch; `pendingNote` is what the agent is told at its next turn's start. */
	record(chatId: string, branch: string, pendingNote?: string): void;
	/** The note kept for the agent, once (it is cleared). */
	takeNote?(chatId: string): string | null;
};

/** The repository's local branches. */
async function localBranchNames(repository: string, env?: NodeJS.ProcessEnv) {
	const listed = await git(
		repository,
		["for-each-ref", "--format=%(refname:short)", "refs/heads"],
		env,
	).catch(() => "");
	return listed.split("\n").filter(Boolean);
}

/** Branches that are never a chat's own: the repository's default (local, remote, configured) and the folder's checked-out branch. */
async function protectedBranchNames(
	repository: string,
	env?: NodeJS.ProcessEnv,
) {
	const names = new Set(["main", "master", "trunk"]);
	const read = (args: string[]) => git(repository, args, env).catch(() => "");
	const [remoteHead, current, configured] = await Promise.all([
		read(["symbolic-ref", "-q", "--short", "refs/remotes/origin/HEAD"]),
		read(["symbolic-ref", "-q", "--short", "HEAD"]),
		read(["config", "--get", "init.defaultBranch"]),
	]);
	for (const name of [remoteHead.replace(/^origin\//, ""), current, configured])
		if (name) names.add(name);
	return [...names];
}

/** The branches some worktree of the repository has checked out (git refuses a second checkout). */
async function branchesCheckedOut(repository: string, env?: NodeJS.ProcessEnv) {
	const listed = await git(
		repository,
		["worktree", "list", "--porcelain"],
		env,
	).catch(() => "");
	return new Set(
		listed
			.split("\n")
			.filter((line) => line.startsWith("branch refs/heads/"))
			.map((line) => line.slice("branch refs/heads/".length)),
	);
}

/** What the worktree's HEAD is: a branch, a detached commit, or unreadable. */
export async function worktreeBranchState(
	directory: string,
	env?: NodeJS.ProcessEnv,
): Promise<BranchState> {
	try {
		const ref = await git(directory, ["symbolic-ref", "-q", "HEAD"], env).catch(
			() => "",
		);
		if (ref.startsWith("refs/heads/"))
			return { kind: "branch", name: ref.slice("refs/heads/".length) };
		const head = await git(directory, ["rev-parse", "HEAD"], env);
		return { kind: "detached", head };
	} catch {
		return { kind: "unreadable" };
	}
}

async function gitOk(cwd: string, args: string[], env?: NodeJS.ProcessEnv) {
	return git(cwd, args, env).then(
		() => true,
		() => false,
	);
}

/** A rebase, merge, cherry-pick or revert the worktree is in the middle of. */
async function operationInProgress(directory: string, env?: NodeJS.ProcessEnv) {
	for (const marker of [
		"rebase-merge",
		"rebase-apply",
		"MERGE_HEAD",
		"CHERRY_PICK_HEAD",
		"REVERT_HEAD",
	]) {
		const where = await git(
			directory,
			["rev-parse", "--git-path", marker],
			env,
		).catch(() => "");
		if (where && fs.existsSync(path.resolve(directory, where))) return marker;
	}
	return null;
}

/**
 * Puts a worktree that is not on the chat's recorded branch back on it,
 * without ever losing a commit or overwriting work: a detached HEAD that
 * only moved along the branch is attached again, one with commits the branch
 * lacks is refused (the person decides), a worktree in the middle of a
 * rebase or merge is left alone. Throws LocalFolderRefused with the reason.
 */
async function restoreChatBranch(
	directory: string,
	recorded: string,
	actual: BranchState,
	reason: string,
	env?: NodeJS.ProcessEnv,
) {
	const refuse = (why: string) =>
		new LocalFolderRefused(
			`This chat's worktree is not on its branch ${recorded} (${reason}), and ${why} Run \`git switch ${recorded}\` in ${directory}, then send again.`,
		);
	const busy = await operationInProgress(directory, env);
	if (busy)
		throw refuse(
			`a ${busy
				.replace(/_HEAD$/, "")
				.replace(/-/g, " ")
				.toLowerCase()} is in progress there, so it was left alone.`,
		);
	const tip = await git(
		directory,
		["rev-parse", "--verify", "--quiet", `refs/heads/${recorded}`],
		env,
	).catch(() => "");
	const switchTo = async (args: string[]) => {
		try {
			await git(directory, ["switch", "--quiet", ...args], env);
		} catch (error) {
			const detail = (error as { stderr?: string }).stderr?.trim();
			throw refuse(
				`git would not switch: ${detail ? (detail.split("\n").at(-1) ?? "") : "git failed"}.`,
			);
		}
	};
	if (actual.kind === "detached") {
		const head =
			actual.head ?? (await git(directory, ["rev-parse", "HEAD"], env));
		if (!tip) return switchTo(["-c", recorded]);
		if (head === tip) return switchTo([recorded]);
		// The branch is behind the detached commits: moving it forward loses nothing.
		if (await gitOk(directory, ["merge-base", "--is-ancestor", tip, head], env))
			return switchTo(["-C", recorded]);
		if (await gitOk(directory, ["merge-base", "--is-ancestor", head, tip], env))
			return switchTo([recorded]);
		throw refuse(
			`its commits (${head.slice(0, 8)}) are not on that branch; switching would hide them. Keep them with \`git branch rescue\` first.`,
		);
	}
	return switchTo(tip ? [recorded] : ["-c", recorded]);
}

/**
 * What git says the chat's branch is now, compared with the one on record.
 * A branch the agent or the person moved the chat to is followed (recorded,
 * and said to the agent once); one that breaks the chat's push rules (the
 * default branch, a detached HEAD, another chat's branch) is put back or
 * refused. Run at a turn's start and before a commit or push.
 */
export async function settleChatBranch(
	directory: string,
	repository: string,
	chatId: string,
	recorded: string,
	chatBranch: ChatBranchRecord | undefined,
	env?: NodeJS.ProcessEnv,
	/** "end": before a commit or push, where the agent is told at the next turn's start. */
	at: "start" | "end" = "start",
): Promise<{ branch: string; note?: string }> {
	const actual = await worktreeBranchState(directory, env);
	const [protectedBranches, branches] = await Promise.all([
		protectedBranchNames(repository, env),
		localBranchNames(repository, env),
	]);
	const judgement = judgeChatBranch({
		recorded,
		actual,
		protectedBranches,
		heldByOthers: branches.filter(
			(name) => name.startsWith("ytimesy/local-") && name !== recorded,
		),
		windows: process.platform === "win32",
	});
	if (judgement.kind === "same") return { branch: recorded };
	if (judgement.kind === "follow") {
		const note = branchChangedNote({
			kind: "followed",
			from: judgement.from,
			to: judgement.to,
		});
		chatBranch?.record(chatId, judgement.to, at === "end" ? note : undefined);
		return { branch: judgement.to, note };
	}
	await restoreChatBranch(
		directory,
		recorded,
		judgement.actual,
		judgement.reason,
		env,
	);
	return {
		branch: recorded,
		note: branchChangedNote({
			kind: "restored",
			to: recorded,
			reason: judgement.reason,
		}),
	};
}

/** Where a chat's worktree and branch are, whether or not they exist yet. */
export function chatWorktreePlace(repository: string, sessionId: string) {
	const short = sessionId.slice(0, 8);
	return {
		directory: path.join(
			path.dirname(repository),
			".ytimesy-worktrees",
			`${path.basename(repository)}-${short}`,
		),
		branch: localChatBranch(sessionId),
	};
}

function sameDirectory(a: string, b: string) {
	const real = (value: string) => {
		try {
			return fs.realpathSync.native(value);
		} catch {
			return path.resolve(value);
		}
	};
	return real(a) === real(b);
}

/**
 * Worktrees made while the person still types a new chat's first message
 * (prepareChatWorktree). Each is noted in a file until its chat's first turn
 * takes it, so one that was never used is removed: when the message does not
 * come, or at the next start after the app ended without doing so.
 */
type PreparedWorktree = {
	readonly folder: string;
	readonly repository: string;
	readonly directory: string;
	readonly branch: string;
	/** The commit it was made from: the chat starts from the newest one. */
	readonly head: string;
};
const prepared = new Map<
	string,
	{
		readonly made: Promise<PreparedWorktree | null>;
		removed?: Promise<void>;
	}
>();

const preparedNotes = (env: NodeJS.ProcessEnv) =>
	path.join(
		env.YTIMESY_STATE_DIR ?? path.join(env.HOME ?? os.homedir(), ".ytimesy"),
		"prepared-worktrees",
	);
const preparedNote = (env: NodeJS.ProcessEnv, sessionId: string) =>
	path.join(
		preparedNotes(env),
		`${sessionId.replace(/[^0-9a-f-]/gi, "")}.json`,
	);

/** Removes a worktree nothing was done in, and its branch; git refuses one with changes, which stays. */
async function removePrepared(
	{ repository, directory, branch, head }: PreparedWorktree,
	env: NodeJS.ProcessEnv,
) {
	if (fs.existsSync(directory)) {
		const at = await git(directory, ["rev-parse", "HEAD"], env).catch(() => "");
		if (at !== head) return;
		if (!(await gitOk(repository, ["worktree", "remove", directory], env)))
			return;
	}
	// Only while it is still at the commit it was made from.
	await gitOk(
		repository,
		["update-ref", "-d", `refs/heads/${branch}`, head],
		env,
	);
}

/**
 * Makes a new chat's worktree before its first message. Null where that is
 * more than a plain checkout (nothing committed, a folder inside a repository,
 * a checkout hook of the person's, a branch or folder that exists already):
 * the first turn does it then, as ever.
 */
export async function prepareChatWorktree(
	folder: string,
	sessionId: string,
	env: NodeJS.ProcessEnv,
	chatBranch?: ChatBranchRecord,
): Promise<{ repository: string; directory: string } | null> {
	if (prepared.has(sessionId) || chatBranch?.recorded(sessionId)) return null;
	const note = preparedNote(env, sessionId);
	const make = async (): Promise<PreparedWorktree | null> => {
		const [top, head, hooks] = (
			await git(
				folder,
				["rev-parse", "--show-toplevel", "HEAD", "--git-path", "hooks"],
				env,
			)
		).split("\n");
		if (!top || !head || !hooks || !sameDirectory(folder, top)) return null;
		if (fs.existsSync(path.resolve(folder, hooks, "post-checkout")))
			return null;
		const repository = path.resolve(top);
		const { directory, branch } = chatWorktreePlace(repository, sessionId);
		if (fs.existsSync(directory)) return null;
		if (
			chooseChatBranch(sessionId, await localBranchNames(repository, env)) !==
			branch
		)
			return null;
		const worktree = { folder, repository, directory, branch, head };
		fs.mkdirSync(path.dirname(note), { recursive: true });
		fs.writeFileSync(note, JSON.stringify(worktree), { mode: 0o600 });
		try {
			await git(
				repository,
				["worktree", "add", "-b", branch, directory, head],
				env,
			);
		} catch (error) {
			await removePrepared(worktree, env);
			fs.rmSync(note, { force: true });
			throw error;
		}
		shareInstalledDependencies(repository, directory, env);
		return worktree;
	};
	const entry = { made: make().catch(() => null) };
	prepared.set(sessionId, entry);
	const made = await entry.made;
	if (!made && prepared.get(sessionId) === entry) prepared.delete(sessionId);
	return made;
}

/** The message did not come: the chat's prepared worktree goes, unless its turn took it. */
export async function dropPreparedWorktree(
	sessionId: string,
	env: NodeJS.ProcessEnv,
) {
	const entry = prepared.get(sessionId);
	if (!entry) return;
	entry.removed ??= (async () => {
		const made = await entry.made;
		if (made) await removePrepared(made, env);
		fs.rmSync(preparedNote(env, sessionId), { force: true });
	})()
		.catch(() => undefined)
		.finally(() => {
			if (prepared.get(sessionId) === entry) prepared.delete(sessionId);
		});
	await entry.removed;
}

/** Removes what an app that ended while the person typed left. */
export async function removeLeftWorktrees(env: NodeJS.ProcessEnv) {
	const notes = preparedNotes(env);
	const names = await fs.promises.readdir(notes).catch(() => []);
	for (const name of names) {
		const note = path.join(notes, name);
		try {
			const left = JSON.parse(
				fs.readFileSync(note, "utf8"),
			) as PreparedWorktree;
			const place = chatWorktreePlace(
				left.repository,
				name.replace(/\.json$/, ""),
			);
			// Only what this file can have been written for.
			if (place.directory === left.directory && place.branch === left.branch)
				await removePrepared(left, env);
		} catch {
			// Not readable: nothing is known to remove.
		}
		fs.rmSync(note, { force: true });
	}
}

/** The first turn takes the prepared worktree, if it is what the turn would make now. */
async function takePreparedWorktree(
	folder: string,
	sessionId: string,
	env: NodeJS.ProcessEnv,
): Promise<PreparedWorktree | null> {
	const entry = prepared.get(sessionId);
	if (!entry) return null;
	const made = await entry.made;
	if (entry.removed || !made) {
		await entry.removed;
		return null;
	}
	const [head, branch, at] = await Promise.all([
		git(folder, ["rev-parse", "HEAD"], env).catch(() => ""),
		git(made.directory, ["symbolic-ref", "--short", "HEAD"], env).catch(
			() => "",
		),
		git(made.directory, ["rev-parse", "HEAD"], env).catch(() => ""),
	]);
	if (
		entry.removed ||
		made.folder !== folder ||
		head !== made.head ||
		at !== made.head ||
		branch !== made.branch
	) {
		await dropPreparedWorktree(sessionId, env);
		return null;
	}
	// The chat's own from here on: nothing removes it any more.
	prepared.delete(sessionId);
	fs.rmSync(preparedNote(env, sessionId), { force: true });
	return made;
}

/** The chat's worktree, made on its first turn (from the repository's HEAD). */
export async function ensureChatWorktree(
	folder: string,
	sessionId: string,
	env?: NodeJS.ProcessEnv,
	setup?: GitSetupOptions,
	chatBranch?: ChatBranchRecord,
): Promise<ChatWorktree> {
	if (!fs.existsSync(folder))
		throw new LocalFolderRefused(
			`The chat's folder is gone from this computer (${folder}).`,
		);
	if (setup?.carryUncommitted)
		await dropPreparedWorktree(sessionId, env ?? process.env);
	const ready = await takePreparedWorktree(
		folder,
		sessionId,
		env ?? process.env,
	);
	if (ready) {
		chatBranch?.record(sessionId, ready.branch);
		return {
			repository: ready.repository,
			directory: ready.directory,
			branch: ready.branch,
		};
	}
	let repository: string;
	let gitSetupNotice: string | undefined;
	const gitStarted = Date.now();
	try {
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	} catch (error) {
		// A git that never answered is a folder the OS has not opened to this
		// app; never "not a repository" (which would try git init there).
		if (error instanceof GitTimedOut) {
			const openedBefore = folderOpenedBefore(folder);
			noteFolderCheck({
				outcome: openedBefore ? "slow" : "timeout",
				git: "timeout",
				openedBefore,
				ms: Date.now() - gitStarted,
			});
			throw openedBefore
				? new FolderTooSlow(error)
				: new FolderAccessBlocked(error);
		}
		// Nor is a git that could not start: that says nothing about the folder.
		if (gitCouldNotStart(error)) {
			const code = (error as { code: string }).code;
			noteFolderCheck({
				outcome: "failed",
				git: FOLDER_LOOK_CODES.find((known) => known === code) ?? "unknown",
				openedBefore: folderOpenedBefore(folder),
				ms: Date.now() - gitStarted,
			});
			throw new FolderUnopened(error);
		}
		if (!setup)
			throw new LocalFolderRefused(
				`${folder} is not a git repository. Local chats work in a git worktree: run \`git init\` there and commit once, then send again.`,
			);
		const made = await setUpGit(folder, setup, env);
		if (made === null)
			return {
				repository: path.resolve(folder),
				directory: path.resolve(folder),
				branch: "",
				inPlace: true,
				...(setup.firstTurn === false ? {} : { gitSetupNotice: NO_GIT_NOTICE }),
			};
		gitSetupNotice = made;
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	}
	// A folder inside a larger repository would hand the agent the whole
	// repository and put the worktree beside its top folder.
	if (!sameDirectory(folder, repository))
		throw new LocalFolderRefused(
			`Pick the top folder of the repository: ${repository}`,
		);
	// `git init` and nothing committed yet: a worktree needs a commit to start from.
	if (setup && (await hasNoCommits(repository, env)))
		gitSetupNotice = await oneAtATime(repository, async () =>
			(await hasNoCommits(repository, env))
				? commitFirst(repository, setup, env)
				: undefined,
		);
	const place = chatWorktreePlace(repository, sessionId);
	const recorded = chatBranch?.recorded(sessionId) ?? null;
	const said = (extra: { branch: string; note?: string }) => ({
		repository,
		directory: place.directory,
		branch: extra.branch,
		...(extra.note ? { branchNote: extra.note } : {}),
		...(gitSetupNotice ? { gitSetupNotice } : {}),
	});
	if (fs.existsSync(path.join(place.directory, ".git"))) {
		// Its HEAD is compared with the record; a worktree from before the record
		// existed is where the record starts (what it is on is the chat's branch).
		const actual = await worktreeBranchState(place.directory, env);
		const start =
			recorded ??
			(actual.kind === "branch" &&
			!whyUnusableChatBranch(actual.name, {
				protectedBranches: await protectedBranchNames(repository, env),
			})
				? actual.name
				: place.branch);
		if (!recorded) chatBranch?.record(sessionId, start);
		return said(
			await settleChatBranch(
				place.directory,
				repository,
				sessionId,
				start,
				chatBranch,
				env,
			),
		);
	}
	// No worktree yet (a first turn, or it was removed): the branch is the
	// recorded one, or decided now, before anything runs, and recorded first.
	let branch = recorded;
	let note: string | undefined;
	const decide = async () => {
		const existing = await localBranchNames(repository, env);
		const name = chatBranch
			? chooseChatBranch(sessionId, existing)
			: place.branch;
		if (!name)
			throw new LocalFolderRefused(
				"Branches named ytimesy/... collide with this repository's own branches, so this chat cannot get a branch of its own. Rename or delete the branch called ytimesy.",
			);
		if (name !== place.branch)
			note = branchChangedNote({ kind: "created", to: name });
		return name;
	};
	for (let attempt = 0; ; attempt++) {
		branch ??= await decide();
		chatBranch?.record(sessionId, branch);
		const exists = await gitOk(
			repository,
			["rev-parse", "--verify", "--quiet", `refs/heads/${branch}`],
			env,
		);
		if (recorded && !exists)
			note = branchChangedNote({ kind: "recreated", to: branch });
		try {
			await git(
				repository,
				exists
					? ["worktree", "add", place.directory, branch]
					: ["worktree", "add", "-b", branch, place.directory, "HEAD"],
				env,
			);
			break;
		} catch (error) {
			const detail = (error as { stderr?: string }).stderr?.trim();
			// Another chat took the name between the listing and the add: decide again.
			if (
				!recorded &&
				attempt < 3 &&
				/already exists|cannot lock ref|already (checked out|used by worktree)/i.test(
					detail ?? "",
				)
			) {
				branch = null;
				continue;
			}
			if (/not a valid object name|invalid reference: HEAD/i.test(detail ?? ""))
				throw needsCommit(path.basename(repository));
			throw new LocalFolderRefused(
				`Could not make this chat's worktree in ${place.directory}${detail ? `: ${detail.split("\n").at(-1)}` : ""}.`,
			);
		}
	}
	// The folder's installed dependencies, so the chat can run the tests here.
	shareInstalledDependencies(repository, place.directory, env);
	// A chat continued from a coding agent's session starts from the work the
	// session left uncommitted (the folder is only read).
	if (setup?.carryUncommitted) {
		const notice = carryNotice(
			await carryUncommittedChanges(repository, place.directory),
		);
		if (notice)
			gitSetupNotice = gitSetupNotice ? `${gitSetupNotice} ${notice}` : notice;
	}
	return said({ branch, ...(note ? { note } : {}) });
}

/**
 * Who a commit on this computer is by (the same rule as the cloud's,
 * src/domain/managed-git-bot.ts): the author is the user's connected GitHub
 * identity when the server delivered one (name and email only, so the
 * contribution counts), else the identity of this computer's own git, else
 * the bot; the committer is the bot; the bot's Co-authored-by trailer is
 * always in the message. Everything is per command (environment and the
 * message): no hook is installed and no config is written.
 */
export type LocalCommitAuthor = () => Promise<PublicationAuthor | null>;

async function attributedCommit(
	cwd: string,
	env: NodeJS.ProcessEnv | undefined,
	connected: LocalCommitAuthor | undefined,
	message: string,
	extra: readonly string[] = [],
) {
	const base = env ?? process.env;
	const read = (key: string) =>
		git(cwd, ["config", "--get", key], env).catch(() => "");
	const [name, email, delivered] = await Promise.all([
		read("user.name"),
		read("user.email"),
		connected ? connected().catch(() => null) : null,
	]);
	// Git's own order: the environment's author, then its config.
	const configured = parseCommitAuthor({
		name: base.GIT_AUTHOR_NAME || name,
		email: base.GIT_AUTHOR_EMAIL || email,
	});
	const { author, committer } = localCommitIdentity({
		connected: parseCommitAuthor(delivered),
		configured,
	});
	await git(
		cwd,
		[
			"-c",
			"commit.gpgsign=false",
			"commit",
			"--quiet",
			...extra,
			"-m",
			withManagedTrailer(message),
		],
		{
			...base,
			GIT_AUTHOR_NAME: author.name,
			GIT_AUTHOR_EMAIL: author.email,
			GIT_COMMITTER_NAME: committer.name,
			GIT_COMMITTER_EMAIL: committer.email,
		},
	);
}

/** The repository a chat's worktree belongs to (its top folder). */
async function repositoryOfWorktree(
	directory: string,
	env?: NodeJS.ProcessEnv,
) {
	const common = path.resolve(
		directory,
		await git(directory, ["rev-parse", "--git-common-dir"], env),
	);
	return path.dirname(common);
}

/** Before a commit or push: the worktree is on the chat's recorded branch, or it is followed or put back. */
async function settleWorkspaceBranch(
	workspace: {
		readonly cwd: string;
		readonly branch?: string;
		readonly chatId?: string;
	},
	chatBranch: ChatBranchRecord | undefined,
	env?: NodeJS.ProcessEnv,
) {
	if (!workspace.chatId) return undefined;
	const recorded =
		chatBranch?.recorded(workspace.chatId) ?? workspace.branch ?? null;
	if (!recorded) return undefined;
	return settleChatBranch(
		workspace.cwd,
		await repositoryOfWorktree(workspace.cwd, env),
		workspace.chatId,
		recorded,
		chatBranch,
		env,
		"end",
	);
}

/** Commits what the turn left in the worktree on the chat's branch (not pushed). */
export function localTurnCommit(
	env?: NodeJS.ProcessEnv,
	author?: LocalCommitAuthor,
	chatBranch?: ChatBranchRecord,
): LocalCommit {
	return async (workspace, message) => {
		const cwd = workspace.cwd;
		// Set up git in this turn: said once, before what the turn committed.
		const setup = (workspace as { gitSetupNotice?: string }).gitSetupNotice;
		// A chat worked in place has no repository: nothing is committed.
		if ((workspace as { inPlace?: boolean }).inPlace)
			return setup ? { notice: setup } : undefined;
		const said = (notice: string) => (setup ? `${setup} ${notice}` : notice);
		// The commit lands on the chat's recorded branch, or says why it cannot.
		const settled = await settleWorkspaceBranch(
			workspace as { cwd: string; branch?: string; chatId?: string },
			chatBranch,
			env,
		).catch((error: unknown) => error as Error);
		if (settled instanceof Error)
			return {
				notice: said(
					`The changes were not committed: ${settled.message} They are in ${cwd}.`,
				),
			};
		await git(cwd, ["add", "-A", "--", ".", ...NO_SECRET_FILES], env);
		const changed = await git(cwd, ["diff", "--cached", "--quiet"], env).then(
			() => false,
			() => true,
		);
		if (!changed) return setup ? { notice: setup } : undefined;
		const branch = await git(cwd, ["branch", "--show-current"], env).catch(
			() => "",
		);
		try {
			await attributedCommit(cwd, env, author, message.slice(0, 200));
		} catch (error) {
			const detail = (error as { stderr?: string }).stderr?.trim();
			return {
				notice: said(
					`The changes were not committed on this computer${detail ? `: ${detail.split("\n").at(-1)}` : ""}. They are in ${cwd}.`,
				),
			};
		}
		const changes = await committedChanges(cwd, env).catch(() => []);
		return {
			notice: said(
				// The branch says where; the worktree's folder (often a long temporary path) is noise here.
				`Committed on ${branch || "the chat's branch"} on this computer; not pushed.`,
			),
			...(changes.length > 0 ? { changes } : {}),
		};
	};
}

const PREVIEW_FILE_BYTES = 60 * 1024;
const PREVIEW_TOTAL_BYTES = 400 * 1024;
const MAX_REPORTED_FILES = 500;

/**
 * What the HEAD commit changed, rename-aware: counts from numstat, kind from
 * name-status, and each file's unified diff as its preview, shortened to the
 * per-file cap (null when the turn's total is spent, or for a binary file,
 * which carries its size instead). Paths are relative to the repository.
 */
export async function committedChanges(
	cwd: string,
	env?: NodeJS.ProcessEnv,
): Promise<FileChangeEntry[]> {
	const base = ["show", "--format=", "-M", "--no-color"];
	const [numstat, status] = await Promise.all([
		git(cwd, [...base, "--numstat", "-z", "HEAD"], env),
		git(cwd, [...base, "--name-status", "-z", "HEAD"], env),
	]);
	const counts: { additions: number; deletions: number; binary: boolean }[] =
		[];
	const numbers = numstat.split("\0");
	for (let i = 0; i < numbers.length; i++) {
		const head = numbers[i];
		if (!head) continue;
		const [added, deleted, name] = head.split("\t");
		// A rename carries an empty name here, then the old and new paths.
		if (name === "") i += 2;
		const binary = added === "-" || deleted === "-";
		counts.push({
			additions: binary ? 0 : Number(added) || 0,
			deletions: binary ? 0 : Number(deleted) || 0,
			binary,
		});
	}
	const files: {
		path: string;
		from: string;
		change: FileChangeEntry["change"];
	}[] = [];
	const fields = status.split("\0");
	for (let i = 0; i < fields.length; i++) {
		const code = fields[i];
		if (!code) continue;
		if (code.startsWith("R") || code.startsWith("C")) {
			files.push({
				from: fields[i + 1] ?? "",
				path: fields[i + 2] ?? "",
				change: "update",
			});
			i += 2;
		} else {
			const file = fields[i + 1] ?? "";
			files.push({
				from: file,
				path: file,
				change: code === "A" ? "add" : code === "D" ? "delete" : "update",
			});
			i += 1;
		}
	}
	let budget = PREVIEW_TOTAL_BYTES;
	const entries: FileChangeEntry[] = [];
	for (const [index, file] of files.slice(0, MAX_REPORTED_FILES).entries()) {
		const count = counts[index] ?? {
			additions: 0,
			deletions: 0,
			binary: false,
		};
		let preview: string | null = null;
		let size: number | undefined;
		if (count.binary) {
			size = await git(
				cwd,
				[
					"cat-file",
					"-s",
					`${file.change === "delete" ? "HEAD~1" : "HEAD"}:${file.path}`,
				],
				env,
			).then(Number, () => undefined);
		} else if (budget > 0) {
			// A diff over git()'s own buffer fails here and has no preview.
			const patch = await git(
				cwd,
				[...base, "--patch", "HEAD", "--", ...new Set([file.from, file.path])],
				env,
			).catch(() => "");
			preview =
				shortenPatch(patch, Math.min(PREVIEW_FILE_BYTES, budget)) || null;
			budget -= preview?.length ?? 0;
		}
		entries.push({
			path: file.path,
			change: file.change,
			additions: count.additions,
			deletions: count.deletions,
			preview,
			...(size === undefined ? {} : { size }),
		});
	}
	return entries;
}

/**
 * Where a helper (subagent) of a local chat works on this computer: a
 * writer in its fork (a worktree beside its lead's, named by its machine id),
 * a reader in its lead's checkout. Null for the chat itself. Only a worktree
 * of the chat's own repository is accepted.
 */
export async function helperCheckout(
	folder: string,
	owner: {
		readonly id: string;
		readonly parentSessionId?: string | null;
		readonly providerRef?: string | null;
		readonly taskPlacement?: string | null;
	},
	env?: NodeJS.ProcessEnv,
) {
	if (!owner.parentSessionId) return null;
	let repository: string;
	try {
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	} catch (error) {
		if (error instanceof GitTimedOut) throw error;
		// The chat works in its folder in place (no git): a reader looks at the
		// folder itself; a writer is refused, since two writers in one folder
		// would overwrite each other and there is no worktree to fork.
		if (owner.taskPlacement === "shared") return folder;
		throw new LocalFolderRefused(
			"This folder has no git, so helpers that write cannot work here.",
		);
	}
	const commonDir = async (directory: string) =>
		path.resolve(
			directory,
			await git(directory, ["rev-parse", "--git-common-dir"], env),
		);
	const expected = await commonDir(repository);
	const ours = async (directory: string) =>
		fs.existsSync(directory) &&
		(await commonDir(directory).catch(() => "")) === expected;
	const fork = localWorkspaceDirectory(owner.providerRef);
	if (fork) {
		// In use again; a worktree removed after its report is added back
		// from the fork's branch (local-helper-forks.ts).
		try {
			takeHelperFork(fork, env);
		} catch {
			// Refused below when it is not there.
		}
		if (!(await ours(fork)))
			throw new LocalFolderRefused(
				"This helper's copy of the chat's checkout is not on this computer.",
			);
		return fork;
	}
	// A reader shares its lead's checkout (read-only, as on a VM).
	const lead = chatWorktreePlace(repository, owner.parentSessionId).directory;
	if (owner.taskPlacement === "shared" && (await ours(lead))) return lead;
	return null;
}

/**
 * A local chat's parents as its helper's tools and report read them: a
 * local chat has no cloud VM, so a parent's VM is its worktree here (where
 * a writer's patch is handed back). A parent with no worktree here, or
 * already a local VM, is left as it is.
 */
export async function withLocalParentVms<
	T extends { readonly id: string; readonly providerRef?: string | null },
>(
	folder: string | null,
	ancestors: readonly T[],
	env?: NodeJS.ProcessEnv,
): Promise<T[]> {
	if (!folder) return [...ancestors];
	let repository: string;
	try {
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	} catch (error) {
		if (error instanceof GitTimedOut) throw error;
		return [...ancestors]; // No git here: no worktrees to point at.
	}
	return ancestors.map((ancestor) => {
		if (localWorkspaceDirectory(ancestor.providerRef)) return ancestor;
		const directory = chatWorktreePlace(repository, ancestor.id).directory;
		return fs.existsSync(directory)
			? { ...ancestor, providerRef: localWorkspaceId(directory) }
			: ancestor;
	});
}

/**
 * Whether the chat's latest message is the person's own git-setup
 * confirmation (isPersonsMessage: another agent's same words do not count).
 */
export async function lastMessageConfirmsGitSetup(session: {
	history?: () => Promise<{ items: unknown }>;
}) {
	const history = await session.history?.().catch(() => undefined);
	const items: { kind?: unknown; text?: unknown; sentBy?: unknown }[] =
		Array.isArray(history?.items) ? history.items : [];
	const last = items.filter((item) => item?.kind === "userMessage").at(-1);
	return isPersonsMessage(last) && isGitSetupConfirmation(String(last?.text));
}

/**
 * `deferredApiTurnWorkspace` for a device's turn: the chat's folder comes
 * from the edge (`devicePlacement`) and must be one the user picked on this
 * computer (`allowed`): a chat placed anywhere else is refused, so nobody
 * else can point the agent at another folder.
 */
export function deviceApiTurnWorkspace(input: {
	readonly session: TurnBoxTurnSession;
	readonly allowed: (folder: string) => boolean;
	readonly env?: NodeJS.ProcessEnv;
	/** Settings for the agent's commands (deviceSecretMemory). */
	readonly variables?: { set(name: string, value: string): void };
	/**
	 * Whether the user turned the default-branch push guard OFF for this
	 * folder in the app. The edge's project setting decides nothing here: a
	 * compromised edge must not be able to switch the guard off.
	 */
	readonly allowDefaultPush?: (folder: string) => boolean;
	/**
	 * Folders the app itself owns and edits live (its mods folder): a chat
	 * there works in the folder in place, with no worktree, so what the agent
	 * writes is what the app loads. The app keeps that folder's git history.
	 */
	readonly worksInPlace?: (folder: string) => boolean;
	/** The bounded folder check before the turn (tests replace it). */
	readonly folderAccess?: (folder: string) => Promise<FolderAccess>;
	/** Whether the chat began as a coding agent's session (its first worktree carries the folder's uncommitted work). */
	readonly carryUncommitted?: (chatId: string) => boolean;
	/** Where this computer remembers each chat's branch (the local store); absent: the worktree is the record. */
	readonly chatBranch?: ChatBranchRecord;
}): typeof deferredApiTurnWorkspace {
	return (machines: WorkspaceMachines, owner, signal) => {
		let prepared: Promise<AgentToolWorkspace> | undefined;
		const prepare = async (): Promise<AgentToolWorkspace> => {
			signal.throwIfAborted();
			const placement = (await input.session.port("devicePlacement", {})) as {
				folder: string | null;
				adoptBranch?: string | null;
			};
			const folder = placement.folder;
			if (!folder || !input.allowed(folder))
				throw new LocalFolderRefused(
					"This computer did not pick this chat's folder. Start local chats from the desktop app on this computer.",
				);
			await assertFolderAccess(folder, input.folderAccess);
			input.variables?.set(
				"YTIMESY_ALLOW_DEFAULT_PUSH",
				input.allowDefaultPush?.(folder) ? "1" : "0",
			);
			const directory = await helperCheckout(folder, owner, input.env);
			let worktree: {
				directory: string;
				inPlace?: true;
				branch?: string;
				branchNote?: string;
				gitSetupNotice?: string;
			};
			if (directory) worktree = { directory };
			else if (input.worksInPlace?.(folder))
				worktree = { directory: path.resolve(folder), inPlace: true };
			else if (placement.adoptBranch) {
				// A chat that came from the cloud: its branch is fetched first.
				worktree = await adoptCloudBranch(
					folder,
					owner.id,
					placement.adoptBranch,
					{
						repository:
							(await folderRepository(folder, input.env)) ?? undefined,
						...(input.chatBranch ? { chatBranch: input.chatBranch } : {}),
					},
					input.env,
				);
				await input.session.port("deviceAdopted", {});
			} else
				worktree = await ensureChatWorktree(
					folder,
					owner.id,
					input.env,
					{
						allowed: input.allowed,
						confirmed: await lastMessageConfirmsGitSetup(input.session),
						firstTurn: await isFirstUserTurn(input.session),
						commitAuthor: portCommitAuthor(input.session),
						...(input.carryUncommitted?.(owner.id)
							? { carryUncommitted: true }
							: {}),
					},
					input.chatBranch,
				);
			// What a commit that ended an earlier turn found (the chat moved to
			// another branch there): said to the agent now, once.
			const pending = input.chatBranch?.takeNote?.(owner.id) ?? null;
			const branchNote = [pending, worktree.branchNote]
				.filter((line): line is string => Boolean(line))
				.filter((line, index, all) => all.indexOf(line) === index)
				.join(" ");
			return {
				machines,
				vm: localWorkspaceId(worktree.directory),
				cwd: worktree.directory,
				...(worktree.inPlace ? { inPlace: true as const } : {}),
				...(worktree.branch
					? { branch: worktree.branch, chatId: owner.id }
					: {}),
				...(branchNote ? { branchNote } : {}),
				...("gitSetupNotice" in worktree &&
				typeof worktree.gitSetupNotice === "string" &&
				worktree.gitSetupNotice
					? { gitSetupNotice: worktree.gitSetupNotice }
					: {}),
			};
		};
		const workspace = () => {
			signal.throwIfAborted();
			prepared ??= prepare();
			return prepared;
		};
		return Object.assign(workspace, {
			checkedOut: workspace,
			pinnedBase: async () => null,
			plannedDirectory: async () => null,
			pinnedBaseFile: async () => null,
		});
	};
}

/** Pushes a chat's branch with the user's git, for moving the chat to the cloud. */
export async function pushChatBranch(
	folder: string,
	sessionId: string,
	env?: NodeJS.ProcessEnv,
	chatBranch?: ChatBranchRecord,
) {
	const repository = path.resolve(
		await git(folder, ["rev-parse", "--show-toplevel"], env).catch((error) => {
			if (error instanceof GitTimedOut) throw error;
			throw new LocalFolderRefused(
				"This folder has no git, so this chat cannot move to the cloud.",
			);
		}),
	);
	const place = chatWorktreePlace(repository, sessionId);
	// The branch on record is the chat's, and the one pushed: the worktree is
	// compared with it first (followed, put back, or refused with the reason).
	const recorded = chatBranch?.recorded(sessionId) ?? place.branch;
	const settled = fs.existsSync(path.join(place.directory, ".git"))
		? await settleChatBranch(
				place.directory,
				repository,
				sessionId,
				recorded,
				chatBranch,
				env,
				"end",
			)
		: { branch: recorded };
	// What the chat changed since its last turn's commit goes too: moving to
	// the cloud must not leave work behind on this computer.
	await localTurnCommit(
		env,
		undefined,
		chatBranch,
	)(
		{
			cwd: place.directory,
			chatId: sessionId,
			branch: settled.branch,
		} as never,
		"Work from this computer before moving to the cloud",
	).catch(() => undefined);
	try {
		await git(
			repository,
			["push", "--quiet", "origin", `${settled.branch}:${settled.branch}`],
			env,
		);
	} catch (error) {
		const detail = (error as { stderr?: string }).stderr ?? "";
		// The name is the chat's: it is neither forced nor renamed.
		if (/rejected|non-fast-forward|fetch first|stale info/i.test(detail))
			throw new Error(
				`origin already has ${settled.branch} with different history, so it was not pushed (nothing was forced or renamed). Merge or rebase it into this chat's worktree, or delete that remote branch, then move again.`,
			);
		throw error;
	}
	return settled.branch;
}

/**
 * A local chat's approved push (the card's Push in the desktop app): that
 * exact commit to the branch, with the user's own git and credentials, never
 * forced. "outdated" when the branch moved since the agent's push was
 * refused; the user's own hooks run as for any push of theirs.
 */
export async function pushApprovedLocally(
	folder: string,
	request: {
		readonly owner: string;
		readonly name: string;
		readonly branch: string;
		readonly oldId: string;
		readonly newId: string;
	},
	env?: NodeJS.ProcessEnv,
): Promise<{ answer: "pushed" | "outdated" | "failed"; detail: string }> {
	const failed = (detail: string) => ({ answer: "failed" as const, detail });
	const top = await git(folder, ["rev-parse", "--show-toplevel"], env).catch(
		() => "",
	);
	if (!top) return failed("the chat's folder is not a git repository");
	const exists = await git(
		top,
		["cat-file", "-e", `${request.newId}^{commit}`],
		env,
	).then(
		() => true,
		() => false,
	);
	if (!exists) return failed("the commit is no longer on this computer");
	const remote = await remoteForRepository(
		top,
		`${request.owner}/${request.name}`,
		env,
	);
	if (!remote)
		return failed(
			`no remote on this computer points at ${request.owner}/${request.name}`,
		);
	const target = `refs/heads/${request.branch}`;
	const current = async () =>
		(await git(top, ["ls-remote", remote, target], env).catch(() => "")).split(
			/\s/,
		)[0] ?? "";
	const before = await current();
	if (
		before !== request.oldId &&
		!(before === "" && /^0+$/.test(request.oldId))
	)
		return { answer: "outdated", detail: "" };
	try {
		await git(
			top,
			["push", "--quiet", remote, `${request.newId}:${target}`],
			env,
		);
	} catch (error) {
		const after = await current();
		if (after !== request.oldId) return { answer: "outdated", detail: "" };
		const detail = (error as { stderr?: string }).stderr
			?.trim()
			.split("\n")
			.at(-1);
		return failed(detail || "git refused the push");
	}
	return { answer: "pushed", detail: "" };
}

/** Where a chat's worktree is on this computer, from the repository folder the user picked. */
export async function chatWorktreeDirectory(
	folder: string,
	sessionId: string,
	env?: NodeJS.ProcessEnv,
) {
	const repository = path.resolve(
		await git(folder, ["rev-parse", "--show-toplevel"], env),
	);
	return chatWorktreePlace(repository, sessionId).directory;
}

const GITHUB_REMOTE = /github\.com[:/]+([^/]+)\/([^/]+?)(?:\.git)?\/?$/;

/** The `owner/name` (lower case) a remote URL points at on GitHub, or null. */
export function githubRepositoryOf(url: string) {
	const match = GITHUB_REMOTE.exec(url.trim());
	return match ? `${match[1]}/${match[2]}`.toLowerCase() : null;
}

async function remoteUrls(top: string, env?: NodeJS.ProcessEnv) {
	const names = (await git(top, ["remote"], env).catch(() => ""))
		.split("\n")
		.filter(Boolean);
	return Promise.all(
		names.map(async (name) => ({
			name,
			url: await git(top, ["config", "--get", `remote.${name}.url`], env).catch(
				() => "",
			),
		})),
	);
}

/** The name of the remote that points at this GitHub repository, or null. */
export async function remoteForRepository(
	top: string,
	repository: string,
	env?: NodeJS.ProcessEnv,
) {
	const wanted = repository.toLowerCase();
	for (const { name, url } of await remoteUrls(top, env))
		if (githubRepositoryOf(url) === wanted) return name;
	return null;
}

/**
 * The GitHub repository a folder's remotes point at (`origin` first), as
 * `owner/name` in lower case; null when it is no repository or has no GitHub
 * remote. The app reports it so a cloud chat finds this folder.
 */
export async function folderRepository(
	folder: string,
	env?: NodeJS.ProcessEnv,
) {
	const top = await git(folder, ["rev-parse", "--show-toplevel"], env).catch(
		() => "",
	);
	if (!top) return null;
	const remotes = await remoteUrls(top, env);
	const ordered = [
		...remotes.filter((remote) => remote.name === "origin"),
		...remotes.filter((remote) => remote.name !== "origin"),
	];
	for (const { url } of ordered) {
		const repository = githubRepositoryOf(url);
		if (repository) return repository;
	}
	return null;
}

/**
 * A cloud chat comes to this computer: fetches its branch from the remote
 * with the user's git and credentials, and makes the chat's worktree on
 * `ytimesy/local-<8>` at that commit. A worktree left by an earlier stay is
 * brought up to the cloud's work when that only moves it forward. Refuses
 * (with a reason) when the branch is not on the remote or the two sides both
 * changed, rather than overwrite or lose work.
 */
export async function adoptCloudBranch(
	folder: string,
	sessionId: string,
	branch: string,
	options: {
		readonly repository?: string;
		readonly chatBranch?: ChatBranchRecord;
	},
	env?: NodeJS.ProcessEnv,
): Promise<ChatWorktree> {
	if (!fs.existsSync(folder))
		throw new LocalFolderRefused(
			`The chat's folder is gone from this computer (${folder}).`,
		);
	let repository: string;
	try {
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	} catch {
		throw new LocalFolderRefused(`${folder} is not a git repository.`);
	}
	if (!sameDirectory(folder, repository))
		throw new LocalFolderRefused(
			`Pick the top folder of the repository: ${repository}`,
		);
	const remote = options.repository
		? await remoteForRepository(repository, options.repository, env)
		: "origin";
	if (!remote)
		throw new LocalFolderRefused(
			`No remote of ${folder} points at ${options.repository}.`,
		);
	try {
		await git(repository, ["fetch", "--quiet", remote, branch], env);
	} catch (error) {
		const detail = (error as { stderr?: string }).stderr?.trim() ?? "";
		throw new LocalFolderRefused(
			/couldn't find remote ref|not found/i.test(detail)
				? `The chat's branch ${branch} is not on the remote, so its work cannot come to this computer. Push it from the cloud chat first.`
				: `Could not fetch ${branch} from ${remote}${detail ? `: ${detail.split("\n").at(-1)}` : ""}.`,
		);
	}
	const tip = await git(repository, ["rev-parse", "FETCH_HEAD^{commit}"], env);
	const place = chatWorktreePlace(repository, sessionId);
	const chatBranch = options.chatBranch;
	const hasWorktree = fs.existsSync(path.join(place.directory, ".git"));
	const recorded = chatBranch?.recorded(sessionId) ?? null;
	// The cloud's branch name is the chat's branch here too (one name on both
	// sides, so moving back pushes the same branch). Only a branch this chat
	// cannot work on (the default branch, one checked out in another folder, a
	// name git or Windows would refuse) gets its usual local name instead.
	let target: string;
	let note: string | undefined;
	if (hasWorktree) {
		const actual = await worktreeBranchState(place.directory, env);
		target =
			recorded ?? (actual.kind === "branch" ? actual.name : place.branch);
	} else if (recorded) {
		target = recorded;
	} else {
		const [protectedBranches, existing] = await Promise.all([
			protectedBranchNames(repository, env),
			localBranchNames(repository, env),
		]);
		const elsewhere = await branchesCheckedOut(repository, env);
		const usable =
			!whyUnusableChatBranch(branch, {
				protectedBranches,
				windows: process.platform === "win32",
			}) && !elsewhere.has(branch);
		const own = usable
			? branch
			: (chooseChatBranch(sessionId, existing) ?? place.branch);
		target = own;
		if (!usable) note = branchChangedNote({ kind: "created", to: own });
	}
	chatBranch?.record(sessionId, target);
	const settled = (landed: { branch: string; note?: string }) => ({
		repository,
		directory: place.directory,
		branch: landed.branch,
		...((landed.note ?? note) ? { branchNote: landed.note ?? note } : {}),
	});
	const ancestor = (older: string, newer: string, cwd: string) =>
		git(cwd, ["merge-base", "--is-ancestor", older, newer], env).then(
			() => true,
			() => false,
		);
	const both = new LocalFolderRefused(
		`This chat's work on this computer and in the cloud both changed. Move it by hand: merge ${branch} into ${target}.`,
	);
	if (hasWorktree) {
		const head = await git(place.directory, ["rev-parse", "HEAD"], env);
		if (!(head === tip || (await ancestor(tip, head, place.directory)))) {
			if (!(await ancestor(head, tip, place.directory))) throw both;
			try {
				await git(place.directory, ["merge", "--ff-only", "--quiet", tip], env);
			} catch {
				throw new LocalFolderRefused(
					"This chat's worktree has uncommitted changes the cloud's work would overwrite. Commit or discard them first.",
				);
			}
		}
		return settled(
			await settleChatBranch(
				place.directory,
				repository,
				sessionId,
				target,
				chatBranch,
				env,
			),
		);
	}
	const local = await git(
		repository,
		["rev-parse", "--verify", "--quiet", `refs/heads/${target}`],
		env,
	).catch(() => "");
	try {
		if (!local) {
			await git(
				repository,
				["worktree", "add", "-b", target, place.directory, tip],
				env,
			);
		} else {
			if (!(await ancestor(tip, local, repository))) {
				if (!(await ancestor(local, tip, repository))) throw both;
				await git(repository, ["branch", "-f", target, tip], env);
			}
			await git(repository, ["worktree", "add", place.directory, target], env);
		}
	} catch (error) {
		if (error === both) throw error;
		const detail = (error as { stderr?: string }).stderr?.trim();
		throw new LocalFolderRefused(
			`Could not make this chat's worktree in ${place.directory}${detail ? `: ${detail.split("\n").at(-1)}` : ""}.`,
		);
	}
	return settled({ branch: target });
}
