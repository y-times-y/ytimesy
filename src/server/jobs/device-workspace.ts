import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import {
	FOLDER_ACCESS_ERROR,
	FOLDER_ACCESS_MESSAGE,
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
import { checkFolderAccess } from "./folder-access";
import { takeHelperFork } from "./local-helper-forks";
import {
	localWorkspaceDirectory,
	localWorkspaceId,
} from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";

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
	if (!access.ok && access.reason !== "missing")
		throw new FolderAccessBlocked(`folder check: ${access.reason}`);
}

export type ChatWorktree = {
	/** The user's repository (its work tree root). */
	readonly repository: string;
	readonly directory: string;
	readonly branch: string;
	/** Set when this turn made the folder a git repository (shown once in the chat). */
	readonly gitSetupNotice?: string;
};

/** What the agent needs to set git up in a folder that is not a repository. */
export type GitSetupOptions = {
	/** The device's allowed-folder check (the folders the user picked). */
	readonly allowed: (folder: string) => boolean;
	/** The user re-sent with GIT_SETUP_CONFIRMATION after a large-folder refusal. */
	readonly confirmed: boolean;
	/** The user's connected GitHub identity, when the server has one (the first commit's author). */
	readonly commitAuthor?: LocalCommitAuthor;
	/** The chat continues a coding agent's session: its folder's uncommitted work is carried into a new worktree. */
	readonly carryUncommitted?: boolean;
};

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
const NO_NODE_MODULES = [":(exclude,glob)**/node_modules/**"];

/** What `git add` would take from a new repository, over the limits, or null. */
async function largeFolderReason(
	folder: string,
	env?: NodeJS.ProcessEnv,
): Promise<string | null> {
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
	if (files.length > SETUP_MAX_FILES) return `over ${SETUP_MAX_FILES} files`;
	let total = 0;
	for (const file of files) {
		const size = fs.lstatSync(path.join(folder, file), {
			throwIfNoEntry: false,
		})?.size;
		if (!size) continue;
		if (size > SETUP_MAX_FILE_BYTES) return "a file over 50 MB";
		total += size;
	}
	return total > SETUP_MAX_TOTAL_BYTES ? "over 500 MB in total" : null;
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
 * filesystem root and folders the user did not pick; a large folder waits for
 * the user's confirmation. What this made is removed when it cannot finish,
 * so a re-send starts clean. Only the folder's own name is ever reported.
 */
async function setUpGit(
	folder: string,
	options: GitSetupOptions,
	env?: NodeJS.ProcessEnv,
): Promise<string> {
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
	try {
		if (!options.confirmed) {
			const reason = await largeFolderReason(folder, env);
			if (reason)
				throw new LocalFolderRefused(
					`${name} is not a git repository and is large (${reason}). Send "${GIT_SETUP_CONFIRMATION}" to set one up here and commit everything git does not ignore.`,
				);
		}
		await git(folder, ["add", "-A", "--", ".", ...NO_NODE_MODULES], env);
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
	return `This folder (${name}) was not a git repository, so I set one up here (git init and a first commit).`;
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
			return fs.realpathSync(value);
		} catch {
			return path.resolve(value);
		}
	};
	return real(a) === real(b);
}

/** The chat's worktree, made on its first turn (from the repository's HEAD). */
export async function ensureChatWorktree(
	folder: string,
	sessionId: string,
	env?: NodeJS.ProcessEnv,
	setup?: GitSetupOptions,
): Promise<ChatWorktree> {
	if (!fs.existsSync(folder))
		throw new LocalFolderRefused(
			`The chat's folder is gone from this computer (${folder}).`,
		);
	let repository: string;
	let gitSetupNotice: string | undefined;
	try {
		repository = path.resolve(
			await git(folder, ["rev-parse", "--show-toplevel"], env),
		);
	} catch (error) {
		// A git that never answered is a folder the OS has not opened to this
		// app; never "not a repository" (which would try git init there).
		if (error instanceof GitTimedOut) throw new FolderAccessBlocked(error);
		if (!setup)
			throw new LocalFolderRefused(
				`${folder} is not a git repository. Local chats work in a git worktree: run \`git init\` there and commit once, then send again.`,
			);
		gitSetupNotice = await setUpGit(folder, setup, env);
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
	const place = chatWorktreePlace(repository, sessionId);
	if (fs.existsSync(path.join(place.directory, ".git")))
		return {
			repository,
			...place,
			...(gitSetupNotice ? { gitSetupNotice } : {}),
		};
	const branchExists = await git(
		repository,
		["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`],
		env,
	).then(
		() => true,
		() => false,
	);
	try {
		await git(
			repository,
			branchExists
				? ["worktree", "add", place.directory, place.branch]
				: ["worktree", "add", "-b", place.branch, place.directory, "HEAD"],
			env,
		);
	} catch (error) {
		const detail = (error as { stderr?: string }).stderr?.trim();
		throw new LocalFolderRefused(
			`Could not make this chat's worktree in ${place.directory}${detail ? `: ${detail.split("\n").at(-1)}` : ""}. A repository needs at least one commit.`,
		);
	}
	// A chat continued from a coding agent's session starts from the work the
	// session left uncommitted (the folder is only read).
	if (setup?.carryUncommitted) {
		const notice = carryNotice(
			await carryUncommittedChanges(repository, place.directory),
		);
		if (notice)
			gitSetupNotice = gitSetupNotice ? `${gitSetupNotice} ${notice}` : notice;
	}
	return {
		repository,
		...place,
		...(gitSetupNotice ? { gitSetupNotice } : {}),
	};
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

/** Commits what the turn left in the worktree on the chat's branch (not pushed). */
export function localTurnCommit(
	env?: NodeJS.ProcessEnv,
	author?: LocalCommitAuthor,
): LocalCommit {
	return async (workspace, message) => {
		const cwd = workspace.cwd;
		// Set up git in this turn: said once, before what the turn committed.
		const setup = (workspace as { gitSetupNotice?: string }).gitSetupNotice;
		const said = (notice: string) => (setup ? `${setup} ${notice}` : notice);
		await git(cwd, ["add", "-A"], env);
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
				`Committed on ${branch || "the chat's branch"} on this computer (${cwd}); not pushed.`,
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
 * name-status, and each file's unified diff as its preview (null when the
 * file's diff is over the per-file cap, the turn's total is spent, or the
 * file is binary). Paths are relative to the repository.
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
		if (!count.binary && budget > 0) {
			const lines = count.additions + count.deletions;
			// Roughly 40 bytes a line at least: skip the read of an obviously huge diff.
			if (lines * 20 <= PREVIEW_FILE_BYTES * 2) {
				const patch = await git(
					cwd,
					[
						...base,
						"--patch",
						"HEAD",
						"--",
						...new Set([file.from, file.path]),
					],
					env,
				).catch(() => "");
				if (
					patch &&
					patch.length <= PREVIEW_FILE_BYTES &&
					patch.length <= budget
				) {
					preview = patch;
					budget -= patch.length;
				}
			}
		}
		entries.push({
			path: file.path,
			change: file.change,
			additions: count.additions,
			deletions: count.deletions,
			preview,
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
async function helperCheckout(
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
	const repository = path.resolve(
		await git(folder, ["rev-parse", "--show-toplevel"], env),
	);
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
	const repository = path.resolve(
		await git(folder, ["rev-parse", "--show-toplevel"], env),
	);
	return ancestors.map((ancestor) => {
		if (localWorkspaceDirectory(ancestor.providerRef)) return ancestor;
		const directory = chatWorktreePlace(repository, ancestor.id).directory;
		return fs.existsSync(directory)
			? { ...ancestor, providerRef: localWorkspaceId(directory) }
			: ancestor;
	});
}

function messageText(content: unknown): string {
	if (typeof content === "string") return content;
	if (!Array.isArray(content)) return "";
	return content
		.map((part) =>
			part && typeof part === "object" && "text" in part
				? String((part as { text: unknown }).text)
				: "",
		)
		.join("");
}

/** Whether the chat's latest user message is the git-setup confirmation. */
export async function lastMessageConfirmsGitSetup(session: {
	history?: () => Promise<{ messages: unknown }>;
}) {
	const history = await session.history?.().catch(() => undefined);
	const messages = Array.isArray(history?.messages) ? history.messages : [];
	const last = [...messages]
		.reverse()
		.find((message) => (message as { role?: string })?.role === "user") as
		| { content?: unknown }
		| undefined;
	return Boolean(last) && isGitSetupConfirmation(messageText(last?.content));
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
	/** The bounded folder check before the turn (tests replace it). */
	readonly folderAccess?: (folder: string) => Promise<FolderAccess>;
	/** Whether the chat began as a coding agent's session (its first worktree carries the folder's uncommitted work). */
	readonly carryUncommitted?: (chatId: string) => boolean;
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
			let worktree: { directory: string };
			if (directory) worktree = { directory };
			else if (placement.adoptBranch) {
				// A chat that came from the cloud: its branch is fetched first.
				worktree = await adoptCloudBranch(
					folder,
					owner.id,
					placement.adoptBranch,
					{
						repository:
							(await folderRepository(folder, input.env)) ?? undefined,
					},
					input.env,
				);
				await input.session.port("deviceAdopted", {});
			} else
				worktree = await ensureChatWorktree(folder, owner.id, input.env, {
					allowed: input.allowed,
					confirmed: await lastMessageConfirmsGitSetup(input.session),
					commitAuthor: portCommitAuthor(input.session),
					...(input.carryUncommitted?.(owner.id)
						? { carryUncommitted: true }
						: {}),
				});
			return {
				machines,
				vm: localWorkspaceId(worktree.directory),
				cwd: worktree.directory,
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
) {
	const repository = path.resolve(
		await git(folder, ["rev-parse", "--show-toplevel"], env),
	);
	const place = chatWorktreePlace(repository, sessionId);
	// What the chat changed since its last turn's commit goes too: moving to
	// the cloud must not leave work behind on this computer.
	await localTurnCommit(env)(
		{ cwd: place.directory } as never,
		"Work from this computer before moving to the cloud",
	).catch(() => undefined);
	await git(
		repository,
		["push", "--quiet", "origin", `${place.branch}:${place.branch}`],
		env,
	);
	return place.branch;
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
	options: { readonly repository?: string },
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
	const ancestor = (older: string, newer: string, cwd: string) =>
		git(cwd, ["merge-base", "--is-ancestor", older, newer], env).then(
			() => true,
			() => false,
		);
	const both = new LocalFolderRefused(
		`This chat's work on this computer and in the cloud both changed. Move it by hand: merge ${branch} into ${place.branch}.`,
	);
	if (fs.existsSync(path.join(place.directory, ".git"))) {
		const head = await git(place.directory, ["rev-parse", "HEAD"], env);
		if (head === tip || (await ancestor(tip, head, place.directory)))
			return { repository, ...place };
		if (!(await ancestor(head, tip, place.directory))) throw both;
		try {
			await git(place.directory, ["merge", "--ff-only", "--quiet", tip], env);
		} catch {
			throw new LocalFolderRefused(
				"This chat's worktree has uncommitted changes the cloud's work would overwrite. Commit or discard them first.",
			);
		}
		return { repository, ...place };
	}
	const local = await git(
		repository,
		["rev-parse", "--verify", "--quiet", `refs/heads/${place.branch}`],
		env,
	).catch(() => "");
	try {
		if (!local) {
			await git(
				repository,
				["worktree", "add", "-b", place.branch, place.directory, tip],
				env,
			);
		} else {
			if (!(await ancestor(tip, local, repository))) {
				if (!(await ancestor(local, tip, repository))) throw both;
				await git(repository, ["branch", "-f", place.branch, tip], env);
			}
			await git(
				repository,
				["worktree", "add", place.directory, place.branch],
				env,
			);
		}
	} catch (error) {
		if (error === both) throw error;
		const detail = (error as { stderr?: string }).stderr?.trim();
		throw new LocalFolderRefused(
			`Could not make this chat's worktree in ${place.directory}${detail ? `: ${detail.split("\n").at(-1)}` : ""}.`,
		);
	}
	return { repository, ...place };
}
