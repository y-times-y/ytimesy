/**
 * The coding-agent sessions on this computer, for "Continue a session": every
 * supported agent's store is listed (read only) without opening a transcript in
 * full, one agent at a time so one slow or broken store never hides the rest.
 *
 * Electron-free. The reading runs where `run` puts it (a worker thread in the
 * app, with a time budget), the list is cached briefly, and the page only ever
 * sees an opaque id: the real reference (store, file) stays in this process.
 */
import crypto from "node:crypto";
import path from "node:path";
import {
	AGENT_SESSIONS_LISTED,
	type AgentSessionRow,
	type AgentSessionsAnswer,
	type AgentSessionsProblem,
	type AgentSessionsRequest,
	type PrepareImportAnswer,
	sessionMatches,
} from "../../../../src/domain/agent-sessions-view.ts";
import {
	LOCAL_AGENT_NAMES,
	type LocalAgent,
} from "../../../../src/domain/local-import-view.ts";
import type { ImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import {
	AGENT_TOOLS,
	type AgentTool,
	discoverAllSessions,
	type SessionRef,
} from "../../../../src/local-sessions/index.ts";
import type { FolderPlan } from "./ensure-chat-folder.ts";

/** What one agent's discovery returns (structured-clone safe: it crosses the worker boundary). */
export type ToolDiscovery = {
	readonly tool: AgentTool;
	readonly sessions: readonly {
		readonly id: string;
		readonly cwd: string;
		readonly title?: string;
		readonly updatedAt: number;
		readonly messageCount: number;
		readonly branch?: string;
		readonly gitRoot?: string;
		readonly ref: SessionRef;
	}[];
	readonly error?: string;
	readonly needsNewerNode?: boolean;
};

export function localAgentOf(tool: AgentTool): LocalAgent {
	return tool === "cursor-agent" ? "cursor" : tool;
}

/** The ids the page sees: stable for a session, revealing nothing about where it is stored. */
export function opaqueSessionId(
	ref: Pick<SessionRef, "tool" | "id" | "location">,
) {
	return crypto
		.createHash("sha256")
		.update(`${ref.tool}\0${ref.id}\0${ref.location}`)
		.digest("hex")
		.slice(0, 24);
}

/** One agent's sessions, read synchronously (runs in the worker). Never throws. */
export function discoverTool(home: string, tool: AgentTool): ToolDiscovery {
	try {
		const result = discoverAllSessions({ home, tools: [tool] });
		const error = result.errors[tool];
		if (result.needsNewerNode.includes(tool))
			return { tool, sessions: [], needsNewerNode: true };
		return {
			tool,
			...(error ? { error } : {}),
			sessions: result.sessions
				.filter(
					(session) =>
						!(session.messageCountExact && session.messageCount === 0),
				)
				.map((session) => {
					const git = session.git === "none" ? null : session.git;
					return {
						id: session.id,
						cwd: session.cwd,
						...(session.title ? { title: session.title } : {}),
						updatedAt: session.updatedAt,
						messageCount: session.messageCount,
						...(git?.branch ? { branch: git.branch } : {}),
						...(git?.root ? { gitRoot: git.root } : {}),
						ref: session.ref,
					};
				}),
		};
	} catch (error) {
		return { tool, sessions: [], error: errorClass(error) };
	}
}

/** The error's class only: a message can carry a path or a line of a transcript. */
function errorClass(error: unknown) {
	return error instanceof Error ? error.name : "Error";
}

function displayPath(folder: string, home: string) {
	if (folder === home) return "~";
	return folder.startsWith(`${home}${path.sep}`)
		? `~${folder.slice(home.length)}`
		: folder;
}

export type AgentSessionsDeps = {
	readonly home: string;
	/**
	 * Reads one agent's store (in a worker thread in the app); rejects when it
	 * ran out of time. A rejection is that agent's problem only.
	 */
	readonly discover: (tool: AgentTool) => Promise<ToolDiscovery>;
	readonly now?: () => number;
	/** Reads one whole session (in a worker thread in the app). */
	readonly read: (ref: SessionRef) => Promise<ImportedHistory>;
	/**
	 * What to do about a session's folder (see ensure-chat-folder.ts): it is
	 * there, it will be created by the first message (maybe elsewhere), or it
	 * cannot be used. Absent: every folder is taken as there.
	 */
	readonly planFolder?: (folder: string) => FolderPlan;
	/** How long a list is reused (default 20 s). */
	readonly ttlMs?: number;
};

/** What a send takes into the chat's store with the session (main process only; never from the page). */
export type TakenImport = {
	readonly items: readonly unknown[];
	readonly messages: readonly unknown[];
	readonly title: string | null;
	readonly source: string;
	readonly folder: string;
	/** The listed session's opaque id: the chat id of its import comes from it. */
	readonly sessionKey: string;
	/** When the original was last written, as the list said (the sidebar's order). */
	readonly originalUpdatedAt: number;
	/**
	 * The moment this read began: everything the original held by then is in
	 * the history, even when the list is older than that.
	 */
	readonly readAt: number;
	readonly model?: string | null;
};

export type AgentSessionService = {
	/** Reads one session fully (in a worker) and keeps it, one at a time, until a send takes it. */
	prepare(id: unknown): Promise<PrepareImportAnswer>;
	/** The prepared history, once: a second take of the same id is undefined. */
	take(importId: unknown): TakenImport | undefined;
	/** The prepared session's items without consuming it; empty for anything else. */
	peek(importId: unknown): readonly unknown[];
	list(request?: AgentSessionsRequest): Promise<AgentSessionsAnswer>;
	/** The reference behind an id the last list returned; undefined for anything else. */
	ref(id: unknown): SessionRef | undefined;
};

/**
 * Measured on a real home (one big Cursor store, a few hundred Codex and Claude
 * files): the stores that take longest start first, so the scan ends with the
 * slowest one instead of starting it last.
 */
const SLOW_FIRST: readonly AgentTool[] = ["cursor", "codex", "claude"];

export function createAgentSessionService(
	deps: AgentSessionsDeps,
): AgentSessionService {
	const now = deps.now ?? Date.now;
	const ttl = deps.ttlMs ?? 20_000;
	let cached: { at: number; answer: AgentSessionsAnswer } | null = null;
	let inflight: Promise<AgentSessionsAnswer> | null = null;
	let refs = new Map<string, SessionRef>();
	let folders = new Map<string, string>();
	let updated = new Map<string, number>();

	async function load(): Promise<AgentSessionsAnswer> {
		// A few workers at a time: each is a thread with its own memory.
		const found: ToolDiscovery[] = [];
		const rank = (tool: AgentTool) => {
			const at = SLOW_FIRST.indexOf(tool);
			return at < 0 ? SLOW_FIRST.length : at;
		};
		const queue = [...AGENT_TOOLS].sort((a, b) => rank(a) - rank(b));
		const work = async () => {
			for (let tool = queue.shift(); tool; tool = queue.shift()) {
				const current = tool;
				found.push(
					await deps.discover(current).catch(
						(error): ToolDiscovery => ({
							tool: current,
							sessions: [],
							error:
								error instanceof Error && error.message === "timeout"
									? "timeout"
									: errorClass(error),
						}),
					),
				);
			}
		};
		await Promise.all(
			Array.from({ length: Math.min(3, queue.length) }, () => work()),
		);
		const rows: (AgentSessionRow & { readonly ref: SessionRef })[] = [];
		const problems = new Map<LocalAgent, AgentSessionsProblem>();
		let withoutFolder = 0;
		for (const result of found) {
			const agent = localAgentOf(result.tool);
			const name = LOCAL_AGENT_NAMES[agent];
			if (result.needsNewerNode)
				problems.set(agent, {
					agent,
					message: `${name} sessions need a newer app version to read.`,
				});
			else if (result.error)
				problems.set(agent, {
					agent,
					message:
						result.error === "timeout"
							? `${name} took too long to read.`
							: `Could not read ${name} sessions.`,
				});
			for (const session of result.sessions) {
				if (!session.cwd || !path.isAbsolute(session.cwd)) {
					withoutFolder++;
					continue;
				}
				const folder = session.gitRoot ?? session.cwd;
				rows.push({
					agent,
					id: opaqueSessionId(session.ref),
					title: session.title?.trim() || null,
					folder,
					display: displayPath(folder, deps.home),
					branch: session.branch ?? null,
					messages: session.messageCount,
					updatedAt: session.updatedAt,
					ref: session.ref,
				});
			}
		}
		rows.sort((a, b) => b.updatedAt - a.updatedAt);
		const kept = rows.slice(0, AGENT_SESSIONS_LISTED);
		refs = new Map(kept.map((row) => [row.id, row.ref]));
		folders = new Map(kept.map((row) => [row.id, row.folder]));
		updated = new Map(kept.map((row) => [row.id, row.updatedAt]));
		return {
			sessions: kept.map(({ ref: _ref, ...row }) => row),
			problems: [...problems.values()],
			withoutFolder,
			truncated: rows.length > kept.length,
		};
	}

	// One prepared session at a time: choosing another replaces it (one per click).
	let prepared: { importId: string; at: number; taken: TakenImport } | null =
		null;
	const PREPARED_TTL_MS = 30 * 60_000;

	return {
		async prepare(id) {
			const ref = typeof id === "string" ? refs.get(id) : undefined;
			if (!ref)
				return {
					ok: false,
					reason: "unknown",
					message: "That session is not in the list any more. Refresh it.",
				};
			prepared = null;
			const readAt = now();
			let history: ImportedHistory;
			try {
				history = await deps.read(ref);
			} catch {
				return {
					ok: false,
					reason: "unreadable",
					message: "Could not read that session.",
				};
			}
			if (history.messageCount === 0)
				return {
					ok: false,
					reason: "empty",
					message: "That session has no messages to continue.",
				};
			const agent = localAgentOf(ref.tool);
			const recorded = folders.get(String(id)) ?? ref.cwd;
			const plan: FolderPlan = deps.planFolder?.(recorded) ?? {
				kind: "exists",
				folder: recorded,
			};
			if (plan.kind === "refused")
				return { ok: false, reason: "unreadable", message: plan.message };
			const folder = plan.folder;
			const importId = crypto.randomUUID();
			prepared = {
				importId,
				at: now(),
				taken: {
					items: history.items,
					messages: history.messages,
					title: history.title,
					source: LOCAL_AGENT_NAMES[agent],
					folder,
					sessionKey: String(id),
					originalUpdatedAt: updated.get(String(id)) ?? now(),
					readAt,
					model: history.model ?? null,
				},
			};
			return {
				ok: true,
				prepared: {
					importId,
					agent,
					title: history.title,
					messages: history.messageCount,
					folder,
					display: displayPath(folder, deps.home),
					folderGone: plan.kind === "create",
					folderNote:
						plan.kind === "create" && plan.fallback
							? `Works in ${displayPath(folder, deps.home)}.`
							: null,
					leftOut: history.leftOutEvents > 0,
					trimmed: history.trimmedForModel,
				},
			};
		},
		peek(importId) {
			return prepared && prepared.importId === importId
				? prepared.taken.items
				: [];
		},
		take(importId) {
			if (!prepared || prepared.importId !== importId) return undefined;
			const held = prepared;
			prepared = null;
			return now() - held.at > PREPARED_TTL_MS ? undefined : held.taken;
		},
		async list(request = {}) {
			const fresh =
				cached && !request.refresh && now() - cached.at < ttl ? cached : null;
			let answer = fresh?.answer;
			if (!answer) {
				inflight ??= load().finally(() => {
					inflight = null;
				});
				answer = await inflight;
				cached = { at: now(), answer };
			}
			const query =
				typeof request.query === "string" ? request.query.trim() : "";
			if (!query) return answer;
			return {
				...answer,
				sessions: answer.sessions.filter((row) => sessionMatches(row, query)),
			};
		},
		ref(id) {
			return typeof id === "string" ? refs.get(id) : undefined;
		},
	};
}

/** The request from the page, checked: only `query` (bounded) and `refresh` pass. */
export function parseAgentSessionsRequest(
	value: unknown,
): AgentSessionsRequest {
	if (!value || typeof value !== "object") return {};
	const raw = value as Record<string, unknown>;
	return {
		...(typeof raw.query === "string" && raw.query.length <= 200
			? { query: raw.query }
			: {}),
		...(raw.refresh === true ? { refresh: true } : {}),
	};
}
