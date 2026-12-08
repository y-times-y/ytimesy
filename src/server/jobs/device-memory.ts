import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createMemoryCore } from "#/domain/memory-core/core";
import type { IndexArm } from "#/domain/memory-core/index-view";
import { localMemoryProject } from "#/domain/memory-core/local-project";
import type { MemoryProject } from "#/domain/memory-layout";
import { memoryToday } from "#/domain/memory-repo";
import {
	type LocalMemoryFiles,
	localMemoryFiles,
} from "../adapters/local-memory-files";
import { localTurnMemory } from "../services/local-turn-memory";
import type { TurnPorts } from "./turn-ports";

/**
 * Memory for chats that run on this computer (docs/local-execution.md,
 * "Memory on this computer"): the shared memory core over plain Markdown files
 * in a folder the app owns (`<userData>/memory`), the same layout the cloud's
 * memory repo has. No embedding, no model or network call, and nothing about
 * memory content goes to ytimesy's servers.
 */

const stores = new Map<string, LocalMemoryFiles>();
/** One store per folder in this process, so its write lock is shared by every turn. */
export function localMemoryStore(memoryDir: string) {
	const root = path.resolve(memoryDir);
	let store = stores.get(root);
	if (!store) {
		store = localMemoryFiles({ root });
		stores.set(root, store);
	}
	return store;
}

const SETTINGS_FILE = ".settings.json";

/** Whether memory is on for chats on this computer (on until the person turns it off). */
export function localMemoryEnabled(memoryDir: string) {
	try {
		const raw = JSON.parse(
			fs.readFileSync(path.join(memoryDir, SETTINGS_FILE), "utf8"),
		) as { enabled?: unknown };
		return raw.enabled !== false;
	} catch {
		return true;
	}
}

export function saveLocalMemoryEnabled(memoryDir: string, enabled: boolean) {
	fs.mkdirSync(memoryDir, { recursive: true });
	fs.writeFileSync(
		path.join(memoryDir, SETTINGS_FILE),
		JSON.stringify({ enabled }),
	);
}

function originRemote(folder: string, env?: NodeJS.ProcessEnv) {
	return new Promise<string | null>((resolve) =>
		execFile(
			"git",
			["-C", folder, "config", "--get", "remote.origin.url"],
			{ timeout: 5000, killSignal: "SIGKILL", ...(env ? { env } : {}) },
			(error, out) => resolve(error ? null : out.trim() || null),
		),
	);
}

/** The project of the chat's folder (null: a chat without a folder has personal notes only). */
export async function localChatProject(
	folder: string | null,
	env?: NodeJS.ProcessEnv,
): Promise<MemoryProject | null> {
	if (!folder) return null;
	return localMemoryProject({
		folder,
		remoteUrl: await originRemote(folder, env),
	});
}

/**
 * Measurement only (docs/research/memory-index-vs-grep-2026-12-08.md): how the
 * index is shown, from YTIMESY_DEV_MEMORY_ARM = `short`, `fallback` or
 * `fixed:<json file>` (a map from a request's text to the lines to show).
 * Unset in every product run.
 */
export function devIndexArm(
	env: NodeJS.ProcessEnv = process.env,
): IndexArm | undefined {
	const raw = env.YTIMESY_DEV_MEMORY_ARM;
	if (!raw) return undefined;
	if (raw === "short") return { kind: "short" };
	if (raw === "fallback") return { kind: "fallback" };
	if (raw.startsWith("fixed:")) {
		const file = raw.slice("fixed:".length);
		return {
			kind: "fixed",
			lines: (query) => {
				if (!query) return [];
				const map = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
					string,
					string[]
				>;
				const key = Object.keys(map).find((k) => query.includes(k));
				return key ? (map[key] ?? []) : [];
			},
		};
	}
	return undefined;
}

/** The memory core of one chat on this computer. */
export function localChatMemoryCore(input: {
	memoryDir: string;
	chatId: string;
	project: MemoryProject | null;
}) {
	const indexArm = devIndexArm();
	return createMemoryCore({
		...(indexArm ? { indexArm } : {}),
		store: localMemoryStore(input.memoryDir),
		project: input.project,
		today: memoryToday,
		source: `local-chat-${input.chatId.slice(0, 8)}`,
	});
}

/**
 * The `turnMemory` port of a turn on this computer: local files when memory is
 * on, nothing when the person turned it off. It never asks the edge, which
 * answers no memory for a chat whose content stays here.
 */
export function deviceMemoryPort(input: {
	memoryDir: string;
	/** The folder this turn works in (the resolved placement), null when it has none. */
	folder: () => Promise<string | null>;
	env?: NodeJS.ProcessEnv;
}): TurnPorts["turnMemory"] {
	return (async (owner: {
		id: string;
		userId: string;
		projectId: string | null;
	}) => {
		if (!localMemoryEnabled(input.memoryDir)) return null;
		const folder = await input.folder().catch(() => null);
		return localTurnMemory(owner, {
			store: localMemoryStore(input.memoryDir),
			project: await localChatProject(folder, input.env),
			...(devIndexArm(input.env ?? process.env)
				? { indexArm: devIndexArm(input.env ?? process.env) as IndexArm }
				: {}),
		});
	}) as unknown as TurnPorts["turnMemory"];
}

/** Helpers on this computer get no memory (their lead reads and writes it). */
export const deviceNoSubagentMemory = (async () =>
	null) as unknown as TurnPorts["subagentMemory"];
