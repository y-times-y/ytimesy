import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { DeviceWorkspaceFailure } from "#/domain/api-turn-failure";
import { localChatBranch } from "../../domain/local-route";
import type { FileChangeEntry } from "../../domain/session-item";
import type { AgentToolWorkspace } from "../services/agent-tool-workspace";
import type { deferredApiTurnWorkspace } from "../services/api-turn-workspace";
import type { WorkspaceMachines } from "../services/workspace-machines";
import type { LocalCommit } from "./device-turn-ports";
import { takeHelperFork } from "./local-helper-forks";
import {
	localWorkspaceDirectory,
	localWorkspaceId,
} from "./local-workspace-machines";
import type { TurnBoxTurnSession } from "./turn-box-client";

const run = promisify(execFile);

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

async function git(
	cwd: string,
	args: readonly string[],
	env?: NodeJS.ProcessEnv,
) {
	const { stdout } = await run("git", [...args], {
		cwd,
		env: env ?? process.env,
		maxBuffer: 16 * 1024 * 1024,
		windowsHide: true,
	});
	return stdout.trim();
}

export type ChatWorktree = {
	/** The user's repository (its work tree root). */
	readonly repository: string;
	readonly directory: string;
	readonly branch: string;
};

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
		throw new LocalFolderRefused(
			`${folder} is not a git repository. Local chats work in a git worktree: run \`git init\` there and commit once, then send again.`,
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
		return { repository, ...place };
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
	return { repository, ...place };
}

/**
 * Who a chat's commit is by when git on this computer has no name or email
 * (common on a fresh machine): the person's own identity whenever git has
 * one, otherwise this, so the work is still committed. Only the missing parts
 * are filled in.
 */
export const LOCAL_COMMIT_FALLBACK = {
	name: "ytimesy",
	email: "ytimesy@users.noreply.ytimesy.com",
} as const;

async function missingIdentity(cwd: string, env?: NodeJS.ProcessEnv) {
	const read = (key: string) =>
		git(cwd, ["config", "--get", key], env).catch(() => "");
	const [name, email] = await Promise.all([
		read("user.name"),
		read("user.email"),
	]);
	return [
		...(name ? [] : ["-c", `user.name=${LOCAL_COMMIT_FALLBACK.name}`]),
		...(email ? [] : ["-c", `user.email=${LOCAL_COMMIT_FALLBACK.email}`]),
	];
}

/** Commits what the turn left in the worktree on the chat's branch (not pushed). */
export function localTurnCommit(env?: NodeJS.ProcessEnv): LocalCommit {
	return async (workspace, message) => {
		const cwd = workspace.cwd;
		await git(cwd, ["add", "-A"], env);
		const changed = await git(cwd, ["diff", "--cached", "--quiet"], env).then(
			() => false,
			() => true,
		);
		if (!changed) return undefined;
		const branch = await git(cwd, ["branch", "--show-current"], env).catch(
			() => "",
		);
		try {
			await git(
				cwd,
				[
					...(await missingIdentity(cwd, env)),
					"commit",
					"--quiet",
					"-m",
					message.slice(0, 200),
				],
				env,
			);
		} catch (error) {
			const detail = (error as { stderr?: string }).stderr?.trim();
			return {
				notice: `The changes were not committed on this computer${detail ? `: ${detail.split("\n").at(-1)}` : ""}. They are in ${cwd}.`,
			};
		}
		const changes = await committedChanges(cwd, env).catch(() => []);
		return {
			notice: `Committed on ${branch || "the chat's branch"} on this computer (${cwd}); not pushed.`,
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
			} else worktree = await ensureChatWorktree(folder, owner.id, input.env);
			return {
				machines,
				vm: localWorkspaceId(worktree.directory),
				cwd: worktree.directory,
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
