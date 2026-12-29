import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readEnvFiles } from "../../../packages/ytimesy-cli/src/env-file";
import { createPrivateRepository } from "../../../packages/ytimesy-cli/src/github-cli";
import {
	checkUntrackedFile,
	filterUntrackedFiles,
} from "../../../packages/ytimesy-cli/src/untracked";
import {
	BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
	runningBackgroundCommands,
	withCommandLeftBehind,
} from "../../domain/background-command";
import {
	approvalError,
	type MovePlan,
	type MovePlanView,
	type MoveRepository,
	messagesHaveKeys,
	newRepositoryName,
	secretNamesOf,
	splitSecretNames,
	userApprovalError,
} from "../../domain/move-to-cloud";
import type { SessionItem } from "../../domain/session-item";
import type { MoveToCloudPorts } from "../services/move-to-cloud-tool";
import {
	type ChatBranchRecord,
	chatWorktreePlace,
	folderRepository,
	git,
	localTurnCommit,
	portCommitAuthor,
	remoteForRepository,
	settleChatBranch,
} from "./device-workspace";
import { PushStopped, pushWithProgress } from "./move-push";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * Moving a local chat to the cloud, the computer's half (docs/design/
 * local-first-chats.md, phase 5; the agent calls it through move_to_cloud).
 * Order, so nothing is ever the only copy in flight: the approved files and
 * the chat's work committed and pushed with the user's own git (a failed push
 * touches nothing on the server), then the chat's history the server lacks
 * (for a content-free chat its first write makes the content the account's in
 * the same transaction; a later failure puts the chat back on this computer,
 * content-free), and only then the server flips the chat's place;
 * secrets follow by name, read from the user's files here and sent straight
 * to the project, never shown to the model.
 */

/** What the local store holds of a chat: its items in order. */
export type MoveHistorySource = {
	items(chatId: string): { position: number; item: unknown }[];
	/** The chat is in the cloud now: this computer's copy becomes a snapshot. */
	markMoved?(chatId: string, rest?: MovedRest): void;
	/** Turns that moved their chat, ended here, and are not wholly in the cloud yet (moved-turn-rest.ts). */
	unsentRest?(): {
		chatId: string;
		after: string | null;
		items: readonly unknown[];
	}[];
	/** The cloud has the whole of it. */
	restSent?(chatId: string): void;
};

/** Where the turn that made the move starts in the chat: after this item (null: it is the chat's first). */
export type MovedRest = { readonly after: string | null };

export type CreatedRepository = {
	readonly fullName: string;
	readonly defaultBranch: string;
	readonly cloneUrl: string;
	readonly sshUrl: string;
};

type MoveSession = Pick<TurnBoxTurnSession, "port" | "itemsFrom"> & {
	readonly turn: { readonly session_id: string };
	/** The chat's items from the server, when no local store holds them. */
	readonly history?: () => Promise<{ readonly items?: readonly unknown[] }>;
};

/** The messages among a chat's items, as the plan, the computer's question and the result count them. */
const messageCount = (items: readonly unknown[]) =>
	items.filter((item) =>
		["userMessage", "agentMessage"].includes(
			String((item as { kind?: unknown }).kind),
		),
	).length;

/** Items per history upload and the most bytes one upload carries. */
const CHUNK_ITEMS = 100;
const CHUNK_BYTES = 1_500_000;
const LISTED_FILES = 200;

class MoveRefused extends Error {}

/**
 * Plans wait here, in this process's memory, keyed by chat. Never in a file:
 * the agent's own shell can write any file in the repository, and a plan it
 * wrote itself would approve whatever it listed. A restart drops them (the
 * agent plans again).
 */
const PLAN_TTL_MS = 60 * 60_000;
const plans = new Map<string, { plan: MovePlan; at: number }>();
function waitingPlan(chatId: string): MovePlan | null {
	const held = plans.get(chatId);
	if (!held) return null;
	if (Date.now() - held.at > PLAN_TTL_MS) {
		plans.delete(chatId);
		return null;
	}
	return held.plan;
}

/** Forgets every waiting plan (tests). */
export function clearMovePlans() {
	plans.clear();
}

/** What the computer's native dialog shows; the move then does exactly this. */
export type MoveSummary = {
	readonly branch: string;
	readonly repository: string;
	readonly newRepository: boolean;
	readonly files: readonly string[];
	readonly secrets: readonly string[];
	readonly historyItems: number;
	readonly messagesHaveKeys?: boolean;
};

/** Copies a regular file's bytes without ever following a link at the end of the path. */
function copyWithoutFollowing(from: string, to: string) {
	const fd = fs.openSync(from, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
	try {
		if (!fs.fstatSync(fd).isFile())
			throw new MoveRefused("Not a regular file.");
		fs.writeFileSync(to, fs.readFileSync(fd), { flag: "wx" });
	} finally {
		fs.closeSync(fd);
	}
}

function failureText(error: unknown) {
	const detail = (error as { stderr?: string }).stderr?.trim();
	return detail ? (detail.split("\n").at(-1) ?? "") : (error as Error).message;
}

async function untrackedFiles(top: string, env?: NodeJS.ProcessEnv) {
	const listed = await git(
		top,
		["ls-files", "--others", "--exclude-standard", "-z"],
		env,
	).catch(() => "");
	return listed.split("\0").filter(Boolean);
}

/** What a turn on this computer moves its chat with, whatever runs the turn. */
export type DeviceMoveOptions = {
	/** The local store's history (absent: the server already holds it). */
	readonly history?: MoveHistorySource;
	/** The native "move this chat?" question (desktop app only); absent: no move. */
	readonly confirmMove?: (summary: MoveSummary) => Promise<boolean>;
	readonly env?: NodeJS.ProcessEnv;
	/** Where this computer remembers each chat's branch (the local store). */
	readonly chatBranch?: ChatBranchRecord;
};

/**
 * The move for one turn on this computer: the same approval, the same native
 * question and the same limits for our own agent's turn (device-turn-ports.ts)
 * and Claude Code's (device-claude-code.ts).
 */
export function deviceMoveForTurn(
	session: MoveSession &
		Pick<TurnBoxTurnSession, "isStandalone" | "canMoveToCloud"> &
		Partial<Pick<TurnBoxTurnSession, "localWakes" | "queuedSends">>,
	options: DeviceMoveOptions,
): MoveToCloudPorts {
	const ports = deviceMoveToCloud({
		session,
		// A chat that stays on this computer has no server record: the move
		// CREATES the cloud chat (docs/design/local-only-chats.md, 4.6). With no
		// server step to do it, the tool says so in one line.
		...(session.isStandalone && !session.canMoveToCloud
			? {
					unavailable:
						"Move to cloud is not available for chats that stay on this computer yet.",
				}
			: {}),
		...(session.canMoveToCloud ? { createsChat: true } : {}),
		...(options.history ? { history: options.history } : {}),
		...(options.confirmMove ? { confirm: options.confirmMove } : {}),
		...(options.env ? { env: options.env } : {}),
		...(options.chatBranch ? { chatBranch: options.chatBranch } : {}),
	});
	/** What would stay behind on this computer, unseen, once the chat is in the cloud. */
	const nothingWaits = () => {
		if (session.queuedSends?.waiting?.())
			throw new Error(
				"Messages are waiting in this chat, and they run on this computer. End this turn so they run first, then move.",
			);
		if (session.localWakes?.waiting())
			throw new Error(
				"This chat has wakes, and they stay on this computer. Cancel them with wake_me first, then make them again after the move.",
			);
	};
	return {
		plan: async (turnId) => {
			nothingWaits();
			return ports.plan(turnId);
		},
		move: async (request) => {
			nothingWaits();
			return ports.move(request);
		},
	};
}

export function deviceMoveToCloud(input: {
	readonly session: MoveSession;
	readonly history?: MoveHistorySource;
	readonly env?: NodeJS.ProcessEnv;
	/** Where this computer remembers each chat's branch (the move pushes that one). */
	readonly chatBranch?: ChatBranchRecord;
	/** Set for a local-only turn: Move to cloud is not available yet; this line is what the agent is told. */
	readonly unavailable?: string;
	/**
	 * A local-only chat has no server record: the commit CREATES the cloud chat,
	 * so it always names the repository the branch was pushed to.
	 */
	readonly createsChat?: boolean;
	/**
	 * The native confirmation on this computer (the desktop app's main process;
	 * the person alone can click it). Absent: nothing can be moved from here.
	 */
	readonly confirm?: (summary: MoveSummary) => Promise<boolean>;
	/** Makes a private repository on the user's own GitHub login (the `gh` CLI). */
	readonly createRepository?: (
		name: string,
		env?: NodeJS.ProcessEnv,
	) => Promise<CreatedRepository>;
}): MoveToCloudPorts {
	const { session, env } = input;
	const sessionId = session.turn.session_id;
	const createRepository =
		input.createRepository ??
		(async (name: string, environment?: NodeJS.ProcessEnv) =>
			createPrivateRepository(name, (environment ?? process.env) as never));

	const folderOf = async () => {
		const placement = (await session.port("devicePlacement", {})) as {
			folder: string | null;
		};
		if (!placement.folder || !fs.existsSync(placement.folder))
			throw new MoveRefused("This chat's folder is not on this computer.");
		const top = path.resolve(
			await git(placement.folder, ["rev-parse", "--show-toplevel"], env).catch(
				() => {
					throw new MoveRefused(
						"This folder has no git, so this chat cannot move to the cloud.",
					);
				},
			),
		);
		const place = chatWorktreePlace(top, sessionId);
		if (!fs.existsSync(path.join(place.directory, ".git")))
			throw new MoveRefused("This chat has no work on this computer yet.");
		// The branch on record is the chat's: the worktree is compared with it
		// (followed, put back, or refused) before anything is planned or pushed.
		const settled = await settleChatBranch(
			place.directory,
			top,
			sessionId,
			input.chatBranch?.recorded(sessionId) ?? place.branch,
			input.chatBranch,
			env,
			"end",
		).catch((error: Error) => {
			throw new MoveRefused(error.message);
		});
		return { top, ...place, branch: settled.branch };
	};

	/** The chat's settled items (before the running turn's own), from the local store. */
	const settledItems = () => {
		const all = input.history?.items(sessionId) ?? [];
		const from = session.itemsFrom;
		const stop = from
			? all.findIndex((entry) => (entry.item as { id?: string }).id === from)
			: -1;
		return stop === -1 ? all : all.slice(0, stop);
	};

	/**
	 * What of the running turn goes with a chat the move creates: the message
	 * that started it (the person's "yes"). The rest of the turn follows when it
	 * ends (moved-turn-rest.ts); if this computer goes away first, the cloud chat
	 * ends on that message and nothing in it runs. A chat with a server record
	 * already has it there.
	 */
	const openingItems = (settled: readonly unknown[]) => {
		if (!input.createsChat || !input.history) return [];
		const all = input.history.items(sessionId).slice(settled.length);
		const end = all.findIndex(
			(entry) => (entry.item as { kind?: string }).kind !== "userMessage",
		);
		return end === -1 ? all : all.slice(0, end);
	};

	/** Every item that goes with the chat when it moves now. */
	const movingItems = () => {
		const settled = settledItems();
		return [...settled, ...openingItems(settled)].map((entry) => entry.item);
	};

	/** Sends the settled items the server lacks, in order. */
	const uploadHistory = async (onState: (contentFree: boolean) => void) => {
		const settled = settledItems();
		const opening = openingItems(settled);
		// A command left running here is not running there.
		const now = Date.now();
		const items = [...settled, ...opening].map((entry) => ({
			...entry,
			item: withCommandLeftBehind(entry.item, now),
		}));
		if (!items.length) return;
		const { ids, contentHome } = (await session.port(
			"deviceMoveState",
			{},
		)) as {
			ids: (string | null)[] | null;
			contentHome?: string;
		};
		// A content-free chat (local-first on) has no item on the server and
		// refuses any: its first history write makes the content the account's,
		// in the same transaction; a failed move puts that back.
		onState(contentHome === "device");
		const have = ids ?? [];
		const firstMissing = items.findIndex(
			(entry, index) => have[index] !== (entry.item as { id?: string }).id,
		);
		if (firstMissing === -1) return;
		let chunk: Record<string, unknown>[] = [];
		let bytes = 0;
		let from = firstMissing;
		const flush = async () => {
			if (!chunk.length) return;
			await session.port("deviceMoveHistory", { from, items: chunk });
			from += chunk.length;
			chunk = [];
			bytes = 0;
		};
		for (const entry of items.slice(firstMissing)) {
			const size = JSON.stringify(entry.item).length;
			if (
				chunk.length >= CHUNK_ITEMS ||
				(chunk.length && bytes + size > CHUNK_BYTES)
			)
				await flush();
			chunk.push(entry.item as Record<string, unknown>);
			bytes += size;
		}
		await flush();
	};

	const plan: MoveToCloudPorts["plan"] = async (turnId) => {
		const { top, directory, branch } = await folderOf();
		const head = await git(directory, ["rev-parse", "HEAD"], env);
		const remoteName = await folderRepository(top, env);
		const repository: MoveRepository = remoteName
			? { kind: "project", name: remoteName }
			: { kind: "new", suggestedName: newRepositoryName(path.basename(top)) };
		const { included, skipped } = filterUntrackedFiles(
			top,
			await untrackedFiles(top, env),
		);
		const names = secretNamesOf(readEnvFiles(top));
		const { accepted, refused } = splitSecretNames(names);
		const saved: MovePlan = {
			planId: randomUUID(),
			turnId,
			startItemId: session.itemsFrom ?? null,
			branch,
			head,
			repository,
			send: included.map((file) => file.path).slice(0, LISTED_FILES),
			skipped: skipped
				.map((file) => ({ path: file.path, reason: file.reason }))
				.slice(0, LISTED_FILES),
			secrets: accepted,
			secretsRefused: refused,
			// Everything said so far, this turn's request included.
			historyItems: messageCount(
				(input.history?.items(sessionId) ?? []).map((entry) => entry.item),
			),
			messagesHaveKeys: messagesHaveKeys(
				settledItems().map((entry) => entry.item as { kind?: unknown }),
			),
		};
		plans.set(sessionId, { plan: saved, at: Date.now() });
		const { turnId: _turn, head: _head, startItemId: _start, ...view } = saved;
		return view satisfies MovePlanView;
	};

	const move: MoveToCloudPorts["move"] = async (request) => {
		const { top, directory, branch } = await folderOf();
		const saved = waitingPlan(sessionId);
		const refusal = approvalError(saved, request);
		if (refusal || !saved) throw new MoveRefused(refusal ?? "Plan first.");
		const files = request.includeFiles ?? [];
		const secretNames = request.secrets ?? [];

		// The newest message this turn has read must be the user's own, after the
		// plan, read from the chat's record (the agent cannot write it).
		const record =
			input.history?.items(sessionId).map((entry) => entry.item) ??
			(await session.history?.().catch(() => undefined))?.items ??
			[];
		const notUser = userApprovalError(
			record as never,
			saved.startItemId,
			session.itemsFrom,
			{
				planId: saved.planId,
				madeThisTurn: request.turnId === saved.turnId,
			},
		);
		if (notUser) throw new MoveRefused(notUser);

		// What is sent is read again now: a file swapped for a link since the plan, or
		// one that stopped passing the checks, is refused before anything is shown.
		for (const relative of files) {
			const verdict = checkUntrackedFile(top, relative);
			if (!verdict.include)
				throw new MoveRefused(`${relative} cannot be sent: ${verdict.reason}.`);
		}

		// The native confirmation, on this computer, listing exactly what follows.
		if (!input.confirm)
			throw new MoveRefused(
				"A move can only be confirmed in the ytimesy desktop app, on the computer the chat runs on. Nothing was sent.",
			);
		const repositoryName =
			saved.repository.kind === "project"
				? saved.repository.name
				: (request.repositoryName ?? saved.repository.suggestedName);
		const historyItems = messageCount(movingItems());
		const confirmed = await input
			.confirm({
				branch,
				repository: repositoryName,
				newRepository: saved.repository.kind === "new",
				files: [...files],
				secrets: [...secretNames],
				historyItems,
				...(saved.messagesHaveKeys ? { messagesHaveKeys: true } : {}),
			})
			.catch(() => false);
		if (!confirmed) {
			plans.delete(sessionId);
			throw new MoveRefused(
				"The user declined on their computer. Nothing was sent. Do not ask again unless they ask you to.",
			);
		}

		// 1. The approved files from the user's folder, then the chat's work.
		let copied = 0;
		for (const relative of files) {
			const from = path.join(top, relative);
			const to = path.join(directory, relative);
			if (fs.existsSync(to) || !fs.existsSync(from)) continue;
			fs.mkdirSync(path.dirname(to), { recursive: true });
			copyWithoutFollowing(from, to);
			copied++;
		}
		await localTurnCommit(
			env,
			portCommitAuthor(session),
			input.chatBranch,
		)(
			{ cwd: directory, chatId: sessionId, branch } as never,
			"Work from this computer before moving to the cloud",
		).catch(() => undefined);

		// 2. The repository and the push, with the user's own git. Before the
		// server is touched: a failed push leaves the chat exactly as it was.
		let repositoryLink: string | undefined;
		try {
			if (saved.repository.kind === "project") {
				const remote = await remoteForRepository(
					top,
					saved.repository.name,
					env,
				);
				if (!remote)
					throw new MoveRefused(
						`No remote on this computer points at ${saved.repository.name}.`,
					);
				await pushWithProgress(top, [remote, `${branch}:${branch}`], env);
			} else {
				const name = repositoryName;
				const created = await createRepository(name, env).catch((error) => {
					throw new MoveRefused(failureText(error));
				});
				repositoryLink = created.fullName;
				const pushed = async (url: string) => {
					await pushWithProgress(
						top,
						[url, `HEAD:refs/heads/${created.defaultBranch}`],
						env,
					);
					await pushWithProgress(top, [url, `${branch}:${branch}`], env);
					return url;
				};
				const url = await pushed(created.cloneUrl).catch((error) => {
					// A stuck push is the answer: not the same wait again over SSH.
					if (error instanceof PushStopped) throw error;
					return pushed(created.sshUrl);
				});
				const remotes = (await git(top, ["remote"], env)).split("\n");
				if (!remotes.includes("origin"))
					await git(top, ["remote", "add", "origin", url], env);
			}
		} catch (error) {
			if (error instanceof MoveRefused) throw error;
			if (error instanceof PushStopped)
				throw new MoveRefused(
					`${error.message}. The chat stays on this computer.`,
				);
			throw new MoveRefused(
				`The push did not work: ${failureText(error)}. The chat stays on this computer.`,
			);
		}

		// 3. The history the server lacks (idempotent: a retry sends nothing
		// twice), then the server flips the chat's place (project linked, same
		// id and history). A chat that was content-free on the server becomes the
		// account's with its first history write (one transaction); if anything
		// after that fails, the chat is put back on its computer, content-free.
		let contentFree = false;
		try {
			await uploadHistory((free) => {
				contentFree = free;
			});
			// A chat that has a server record keeps its project; one that has none is
			// created in the project of the repository it was pushed to.
			const repository =
				repositoryLink ??
				(input.createsChat && saved.repository.kind === "project"
					? saved.repository.name
					: undefined);
			await session.port("deviceMoveCommit", {
				branch,
				...(repository ? { repository } : {}),
			});
		} catch (error) {
			if (contentFree)
				await session.port("deviceMoveAbort", {}).catch(() => undefined);
			throw new MoveRefused(
				`The server did not take the chat: ${failureText(error)}. The branch is pushed; the chat stays on this computer.`,
			);
		}
		plans.delete(sessionId);
		try {
			input.history?.markMoved?.(
				sessionId,
				input.createsChat
					? {
							after:
								(settledItems().at(-1)?.item as { id?: string } | undefined)
									?.id ?? null,
						}
					: undefined,
			);
		} catch {
			// The local copy keeps reading as before; the server holds the chat.
		}

		// 5. Secrets by name: values come from the user's files here, never to the model.
		const values = new Map(readEnvFiles(top).map((v) => [v.name, v.value]));
		const failed: string[] = [];
		let saved_ = 0;
		for (const name of secretNames) {
			const value = values.get(name);
			if (!value) {
				failed.push(name);
				continue;
			}
			try {
				await session.port("deviceSaveSecret", {
					scope: "project",
					name,
					// Runtime secrets are redacted by value: too short a value is plain config.
					kind: value.length >= 6 ? "runtime" : "environment",
					value,
				});
				saved_++;
			} catch {
				failed.push(name);
			}
		}
		const stillRunningHere = runningBackgroundCommands(
			(input.history?.items(sessionId) ?? []).map(
				(entry) => entry.item as SessionItem,
			),
			Date.now(),
			BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
		).map((command) => command.label);
		return {
			moved: true as const,
			branch,
			historyItems,
			files: copied,
			secrets: saved_,
			...(failed.length ? { secretsFailed: failed } : {}),
			...(stillRunningHere.length ? { stillRunningHere } : {}),
		};
	};

	// A chat that stays on this computer has no server record to move yet
	// (local-only chats, phase 5 builds the move): the tool says so in one line.
	if (input.unavailable) {
		const line = input.unavailable;
		const refuse = async () => {
			throw new MoveRefused(line);
		};
		return { plan: refuse, move: refuse } as unknown as MoveToCloudPorts;
	}
	return { plan, move };
}
