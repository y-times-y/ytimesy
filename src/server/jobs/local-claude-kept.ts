import type { ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { mcpServerStates } from "#/domain/claude-mcp-status";
import { debugStep } from "./debug-trace";
import type { LocalBrowserMcp } from "./local-browser-mcp";
import type { LocalClaudeBackground } from "./local-claude-background";

/**
 * The person's own Claude Code, kept running between a chat's messages. A CLI
 * connects to every tool server the person set up before it asks the model for
 * anything (measured: 4 to 5 s a message, 27 s with servers that do not
 * answer), and only once per process. So after an answer that left nothing
 * running the CLI stays, and the chat's next message is written to it; and one
 * is started ahead when the person begins to type.
 *
 * It never decides anything: a turn works out how it would start its CLI, and
 * takes the kept one only when that one was started exactly so (`claudeKey`).
 * Any difference, or any doubt (it spoke by itself, its session was written by
 * someone else, it does not read the message), ends it and the turn starts its
 * own, as every turn did before.
 */

export const KEPT_CLAUDE_MAX = 2;
export const KEPT_CLAUDE_IDLE_MS = 5 * 60_000;
/** One started for a new chat's first message, after the person's last key. */
export const NEW_CHAT_CLAUDE_IDLE_MS = 2 * 60_000;
/** How often a kept CLI is looked at: its chat gone, memory low. */
const SWEEP_MS = 15_000;
/** After this its own writing to the session file is over; a later one is someone else's. */
const OWN_WRITE_MS = 3_000;
/**
 * A tool server that did not answer is tried again this long after an answer,
 * once: meanwhile the CLI reads no message (measured on 2.1.357: up to its
 * whole MCP timeout), so not while the person may be about to send one.
 */
const REVIVE_AFTER_MS = 30_000;
/** One that connects still writes as it starts. */
const STARTING_MS = 12_000;

/** A running CLI whose output one reader at a time takes. */
export type ClaudeProcess = ReturnType<typeof claudeProcess>;

export function claudeProcess(child: ChildProcess) {
	let onLine: (line: string) => void = () => undefined;
	let onChunk: () => void = () => undefined;
	let buffer = "";
	let stderr = "";
	// A CLI that is gone before it read its input says so by its exit.
	child.stdin?.on("error", () => undefined);
	child.stdout?.on("data", (chunk: Buffer) => {
		onChunk();
		buffer += chunk.toString("utf8");
		let end = buffer.indexOf("\n");
		while (end >= 0) {
			const line = buffer.slice(0, end).trim();
			buffer = buffer.slice(end + 1);
			if (line) onLine(line);
			end = buffer.indexOf("\n");
		}
	});
	child.stderr?.on("data", (chunk: Buffer) => {
		stderr = (stderr + chunk.toString("utf8")).slice(-4_000);
	});
	const exited = new Promise<number | null>((resolve) => {
		child.on("close", (code) => resolve(code));
		child.on("error", () => resolve(null));
	});
	return {
		child,
		exited,
		alive: () =>
			child.exitCode === null &&
			child.signalCode === null &&
			child.pid !== undefined &&
			child.stdin?.writable === true,
		/** Whoever reads now: the one before hears nothing more. */
		listen(line: (line: string) => void, chunk: () => void = () => undefined) {
			onLine = line;
			onChunk = chunk;
		},
		write: (text: string) => void child.stdin?.write(text),
		/** What it printed last without a line end. */
		rest: () => buffer.trim(),
		stderr: () => stderr,
		forgetStderr() {
			stderr = "";
		},
	};
}

/**
 * What a CLI was started with, by part: a difference in any is another CLI. It
 * holds the values themselves, so it stays in memory: never saved or logged
 * (only the names of the parts that differ are).
 */
export type ClaudeKey = Readonly<Record<string, string>>;

const exactly = (value: unknown) => JSON.stringify(value) ?? "";

/** Everything a running CLI keeps from its start. Its session and the message are not part of it. */
export function claudeKey(input: {
	readonly bin: string;
	readonly args: readonly string[];
	/** The appended system prompt, without the list of the memory notes (a change of it is told). */
	readonly prompt: string;
	/** ytimesy's tools as the CLI lists them once. */
	readonly tools: unknown;
	readonly cwd: string;
	/** The project's own folder, when the chat works in a worktree of it. */
	readonly repository?: string;
	readonly env: NodeJS.ProcessEnv;
}): ClaudeKey {
	return {
		cli: exactly([input.bin, stamp(input.bin, true)]),
		args: exactly(input.args),
		prompt: exactly(input.prompt),
		tools: exactly(input.tools),
		folder: exactly([input.cwd, inode(input.cwd)]),
		env: exactly(
			Object.entries(input.env).sort(([a], [b]) => (a < b ? -1 : 1)),
		),
		files: exactly(
			claudeFiles(
				input.env,
				input.cwd,
				[input.repository ?? input.cwd].map((folder) => path.resolve(folder)),
			),
		),
	};
}

const differing = (a: ClaudeKey, b: ClaudeKey) =>
	Object.keys({ ...a, ...b }).filter((part) => a[part] !== b[part]);

function stamp(file: string, follow = false): string {
	try {
		const real = follow ? fs.realpathSync(file) : file;
		const { mtimeMs, size, ino } = fs.statSync(real);
		return `${real}:${mtimeMs}:${size}:${ino}`;
	} catch {
		return "";
	}
}

function inode(folder: string) {
	try {
		return fs.statSync(folder).ino;
	} catch {
		return 0;
	}
}

const claudeHome = (env: NodeJS.ProcessEnv) =>
	env.CLAUDE_CONFIG_DIR ??
	path.join(env.HOME ?? env.USERPROFILE ?? os.homedir(), ".claude");

/**
 * The person's own files Claude Code reads as it starts: settings, rules,
 * instructions, tool servers and who is signed in.
 */
function claudeFiles(
	env: NodeJS.ProcessEnv,
	cwd: string,
	repositories: readonly string[],
): unknown {
	const home = claudeHome(env);
	const stamps = new Set<string>();
	const instructions = (file: string, depth = 0) => {
		const seen = stamp(file);
		if (!seen || stamps.has(seen)) return;
		stamps.add(seen);
		if (depth > 4 || !/\.md$/i.test(file)) return;
		let text = "";
		try {
			text = fs.readFileSync(file, "utf8").slice(0, 200_000);
		} catch {
			return;
		}
		// What it brings in with @path.
		for (const [, named] of text.matchAll(/(?:^|\s)@([^\s`]+)/g))
			if (named)
				instructions(
					named.startsWith("~/")
						? path.join(env.HOME ?? os.homedir(), named.slice(2))
						: path.resolve(path.dirname(file), named),
					depth + 1,
				);
	};
	const folder = (directory: string, depth = 0) => {
		const seen = stamp(directory);
		if (!seen) return;
		stamps.add(seen);
		if (depth > 2) return;
		try {
			for (const entry of fs
				.readdirSync(directory, { withFileTypes: true })
				.slice(0, 200))
				if (entry.isDirectory())
					folder(path.join(directory, entry.name), depth + 1);
				else stamps.add(stamp(path.join(directory, entry.name)));
		} catch {
			// Not readable to us: its own time is compared.
		}
	};
	const configured = (directory: string) => {
		for (const name of ["settings.json", "settings.local.json"])
			stamps.add(stamp(path.join(directory, name)));
		instructions(path.join(directory, "CLAUDE.md"));
		for (const name of ["agents", "commands", "skills", "rules"])
			folder(path.join(directory, name));
	};
	configured(home);
	stamps.add(stamp(path.join(home, ".credentials.json")));
	stamps.add(stamp(path.join(home, "plugins", "installed_plugins.json")));
	stamps.add(stamp(path.join(home, "remote-settings.json")));
	for (const managed of [
		"/Library/Application Support/ClaudeCode",
		"/etc/claude-code",
	])
		for (const name of [
			"managed-settings.json",
			"managed-mcp.json",
			"CLAUDE.md",
		])
			stamps.add(stamp(path.join(managed, name)));
	for (let at = path.resolve(cwd); ; at = path.dirname(at)) {
		instructions(path.join(at, "CLAUDE.md"));
		instructions(path.join(at, "CLAUDE.local.md"));
		stamps.add(stamp(path.join(at, ".mcp.json")));
		if (path.join(at, ".claude") !== path.resolve(home))
			configured(path.join(at, ".claude"));
		if (at === path.dirname(at)) break;
	}
	return [[...stamps].sort(), personOf(env, [cwd, ...repositories])];
}

/**
 * Who is signed in and which servers they set up. The CLI rewrites this file
 * all the time (counters, history), so only these parts of it count.
 */
function personOf(env: NodeJS.ProcessEnv, folders: readonly string[]): unknown {
	const file = env.CLAUDE_CONFIG_DIR
		? path.join(env.CLAUDE_CONFIG_DIR, ".claude.json")
		: path.join(env.HOME ?? env.USERPROFILE ?? os.homedir(), ".claude.json");
	try {
		const all = JSON.parse(fs.readFileSync(file, "utf8")) as Record<
			string,
			unknown
		>;
		const account = all.oauthAccount as Record<string, unknown> | undefined;
		const projects = (all.projects ?? {}) as Record<
			string,
			Record<string, unknown> | undefined
		>;
		return [
			account?.accountUuid,
			account?.organizationUuid,
			all.primaryApiKey,
			all.customApiKeyResponses,
			all.mcpServers,
			...folders.map((folder) => {
				const own = projects[folder];
				return [
					own?.mcpServers,
					own?.enabledMcpjsonServers,
					own?.disabledMcpjsonServers,
					own?.disabledMcpServers,
					own?.allowedTools,
				];
			}),
		];
	} catch {
		return null;
	}
}

/** The session's own record, as Claude Code names it; written by another CLI, a kept one no longer knows it all. */
function sessionWrittenAt(
	env: NodeJS.ProcessEnv,
	cwd: string,
	sessionId: string,
) {
	let real = cwd;
	try {
		real = fs.realpathSync(cwd);
	} catch {
		// Compared as it is.
	}
	for (const folder of new Set([real, cwd]))
		try {
			return fs.statSync(
				path.join(
					claudeHome(env),
					"projects",
					folder.replace(/[^a-zA-Z0-9]/g, "-"),
					`${sessionId}.jsonl`,
				),
			).mtimeMs;
		} catch {
			// Under the other name, or none.
		}
	return 0;
}

export type KeptClaude = {
	readonly chatId: string;
	readonly process: ClaudeProcess;
	readonly server: LocalBrowserMcp;
	readonly key: ClaudeKey;
	/** Null: a new chat's, which has no conversation yet. */
	readonly sessionId: string | null;
	readonly cwd: string;
	readonly env: NodeJS.ProcessEnv;
	/** The memory notes it was told of last. */
	readonly memory: string;
	/** Started ahead: it has answered nothing yet. */
	readonly ahead?: true;
	/** Started for a new chat's first message: what it was picked with, and what to do when it is not used. */
	readonly newChat?: { readonly picked: string; readonly unused: () => void };
	/** It tries a tool server again right now, and reads the message after that. */
	readonly reviving?: true;
	/** A line that belongs to the turn before (its suggestion of the next message). */
	readonly late?: (line: string) => void;
};

type Entry = KeptClaude & {
	/** Its turn settled well; a turn that did not keeps nothing. */
	readonly settled: Promise<boolean>;
	usedAt: number;
	/** When it last had something to write to its session. */
	wroteUntil: number;
	/** The servers it tries again, by the ids of the questions. */
	readonly retries: Set<string>;
	revival?: ReturnType<typeof setTimeout>;
};

/** What the CLI prints by itself while it waits for a message; anything else is work nobody asked for. */
function quiet(line: string) {
	try {
		const event = JSON.parse(line) as { type?: string; subtype?: string };
		if (event.type === "system")
			return !/^(init|task_started|compact_boundary)$/.test(
				String(event.subtype),
			);
		return !/^(assistant|user|stream_event|result)$/.test(String(event.type));
	} catch {
		return true;
	}
}

export function createKeptClaudes(options: {
	/** Tracks the processes, so they end with the app however it ends. */
	readonly background: Pick<LocalClaudeBackground, "track" | "rest">;
	/** Ends a CLI and everything it started. */
	readonly end: (child: ChildProcess) => void;
	readonly lowMemory?: () => Promise<boolean>;
	/** The chat moved to the cloud, or is put away. */
	readonly gone?: (chatId: string) => boolean;
	readonly max?: number;
	readonly idleMs?: number;
	readonly newIdleMs?: number;
	readonly sweepMs?: number;
	readonly reviveMs?: number;
	readonly now?: () => number;
}) {
	const now = options.now ?? Date.now;
	const entries = new Map<string, Entry>();
	/** Chats whose turn is being run: nothing is started beside it. */
	const running = new Map<string, number>();
	let timer: ReturnType<typeof setInterval> | undefined;
	let closed = false;

	function drop(entry: Entry, why: string) {
		if (entries.get(entry.chatId) !== entry) return;
		entries.delete(entry.chatId);
		clearTimeout(entry.revival);
		debugStep("claude:kept-ended", { why });
		void entry.server.close();
		entry.process.listen(() => undefined);
		options.end(entry.process.child);
		// Its folder can go only once nothing runs in it.
		if (entry.newChat) void entry.process.exited.then(entry.newChat.unused);
		if (!entries.size) clearInterval(timer);
	}

	async function sweep() {
		for (const entry of [...entries.values()])
			if (
				now() - entry.usedAt >=
				(entry.newChat
					? (options.newIdleMs ?? NEW_CHAT_CLAUDE_IDLE_MS)
					: (options.idleMs ?? KEPT_CLAUDE_IDLE_MS))
			)
				drop(entry, "idle");
			else if (options.gone?.(entry.chatId)) drop(entry, "chat gone");
		if (entries.size && (await options.lowMemory?.().catch(() => false)))
			for (const entry of [...entries.values()]) drop(entry, "low memory");
	}

	return {
		/** A turn of the chat begins; the answer ends it. */
		begin(chatId: string) {
			running.set(chatId, (running.get(chatId) ?? 0) + 1);
			return () => {
				const left = (running.get(chatId) ?? 1) - 1;
				if (left) running.set(chatId, left);
				else running.delete(chatId);
			};
		},
		/** Nothing may be started ahead for the chat: its turn runs, or a CLI waits already (kept a little longer then). */
		busy(chatId: string) {
			if (closed || running.has(chatId)) return true;
			const entry = entries.get(chatId);
			if (entry) entry.usedAt = now();
			return Boolean(entry);
		},
		/** The person picked something else for a new chat's first message: the one that waits for it is not it. */
		endOtherPick(chatId: string, picked: string) {
			const entry = entries.get(chatId);
			if (entry?.newChat && entry.newChat.picked !== picked)
				drop(entry, "another pick");
		},
		/** Keeps a CLI until the chat's next message. */
		hold(kept: KeptClaude, settled: Promise<boolean> = Promise.resolve(true)) {
			const before = entries.get(kept.chatId);
			if (before) drop(before, "replaced");
			if (kept.newChat)
				for (const other of [...entries.values()])
					if (other.newChat) drop(other, "another new chat");
			const entry: Entry = {
				...kept,
				settled,
				usedAt: now(),
				retries: new Set(),
				wroteUntil: now() + (kept.ahead ? STARTING_MS : OWN_WRITE_MS),
			};
			entries.set(kept.chatId, entry);
			options.background.rest(kept.process.child);
			kept.server.rest();
			let revive = "";
			const ask = (request: Record<string, unknown>) => {
				const id = randomUUID();
				entry.process.write(
					`${JSON.stringify({ type: "control_request", request_id: id, request })}\n`,
				);
				return id;
			};
			entry.process.listen((line) => {
				if (entries.get(kept.chatId) !== entry) return;
				if (!quiet(line)) return drop(entry, "worked by itself");
				entry.wroteUntil = Math.max(entry.wroteUntil, now() + OWN_WRITE_MS);
				for (const id of entry.retries)
					if (line.includes(id)) entry.retries.delete(id);
				if (revive && line.includes(revive)) {
					revive = "";
					for (const server of mcpServerStates(line) ?? [])
						if (server.state === "failed")
							entry.retries.add(
								ask({ subtype: "mcp_reconnect", serverName: server.name }),
							);
				}
				kept.late?.(line);
			});
			void entry.process.exited.then(() => drop(entry, "exited"));
			void settled.then(
				(well) => {
					if (!well) return drop(entry, "turn did not settle");
					if (entries.get(kept.chatId) !== entry) return;
					entry.revival = setTimeout(() => {
						revive = ask({ subtype: "mcp_status" });
					}, options.reviveMs ?? REVIVE_AFTER_MS);
					entry.revival.unref?.();
				},
				() => drop(entry, "turn did not settle"),
			);
			const waiting = [...entries.values()].sort((a, b) => a.usedAt - b.usedAt);
			for (const oldest of waiting.slice(
				0,
				Math.max(0, waiting.length - (options.max ?? KEPT_CLAUDE_MAX)),
			))
				drop(oldest, "too many");
			clearInterval(timer);
			timer = setInterval(() => void sweep(), options.sweepMs ?? SWEEP_MS);
			timer.unref?.();
			void sweep();
		},
		/** The chat's kept CLI, when it is the one this turn would start; otherwise it is ended. */
		async take(
			chatId: string,
			wanted: { readonly key: ClaudeKey; readonly sessionId: string | null },
		): Promise<KeptClaude | null> {
			const entry = entries.get(chatId);
			if (!entry) return null;
			const well = await entry.settled.catch(() => false);
			if (entries.get(chatId) !== entry) return null;
			const other = differing(entry.key, wanted.key);
			const why = !well
				? "turn did not settle"
				: !entry.process.alive()
					? "exited"
					: entry.sessionId !== wanted.sessionId
						? "another session"
						: other.length
							? `changed: ${other.join(", ")}`
							: entry.sessionId !== null &&
									sessionWrittenAt(entry.env, entry.cwd, entry.sessionId) >
										entry.wroteUntil
								? "session written by another"
								: null;
			if (why) {
				drop(entry, why);
				return null;
			}
			entries.delete(chatId);
			clearTimeout(entry.revival);
			if (!entries.size) clearInterval(timer);
			debugStep("claude:kept-taken", { ahead: Boolean(entry.ahead) });
			return entry.retries.size ? { ...entry, reviving: true } : entry;
		},
		/** The chat's kept CLI is not wanted any more. */
		end(chatId: string) {
			const entry = entries.get(chatId);
			if (entry) drop(entry, "ended");
		},
		/** The CLI was updated: what waits is the old version, so the next message starts the new one. */
		endWaiting() {
			for (const entry of [...entries.values()]) drop(entry, "CLI updated");
		},
		lowMemory: async () =>
			(await options.lowMemory?.().catch(() => false)) === true,
		count: () => entries.size,
		/** The app is closing. */
		endAll() {
			closed = true;
			for (const entry of [...entries.values()]) drop(entry, "app closes");
		},
	};
}

export type KeptClaudes = ReturnType<typeof createKeptClaudes>;

/**
 * How a chat's CLI was started last, kept beside its session id, so one can be
 * started ahead while the person types: also the first time after the app
 * opened. The turn compares it with what it needs, so an old one costs nothing.
 */
export type ClaudeRecipe = {
	readonly sessionId: string;
	readonly folder: string;
	readonly repository: string;
	readonly cwd: string;
	readonly model: string;
	readonly args: readonly string[];
	readonly prompt: string;
	readonly memory: string;
	readonly tools: readonly unknown[];
	/** The variables ytimesy added to the app's own. */
	readonly env: Readonly<Record<string, string>>;
};

const RECIPES_KEPT = 30;

export function saveClaudeRecipe(file: string, recipe: ClaudeRecipe) {
	try {
		fs.mkdirSync(path.dirname(file), { recursive: true });
		fs.writeFileSync(file, JSON.stringify(recipe), { mode: 0o600 });
		const directory = path.dirname(file);
		const all = fs
			.readdirSync(directory)
			.filter((name) => name.endsWith(".start.json"))
			.map((name) => path.join(directory, name))
			.map((name) => ({ name, at: fs.statSync(name).mtimeMs }))
			.sort((a, b) => b.at - a.at);
		for (const { name } of all.slice(RECIPES_KEPT)) fs.rmSync(name);
	} catch {
		// Nothing is started ahead then.
	}
}

/** How the folder's chats were started last with this model: a new chat of it starts the same way. */
export function lastClaudeRecipe(
	directory: string,
	matches: (recipe: ClaudeRecipe, chatId: string) => boolean,
): ClaudeRecipe | null {
	try {
		const files = fs
			.readdirSync(directory)
			.filter((name) => name.endsWith(".start.json"))
			.map((name) => ({
				name,
				at: fs.statSync(path.join(directory, name)).mtimeMs,
			}))
			.sort((a, b) => b.at - a.at);
		for (const { name } of files) {
			const recipe = readClaudeRecipe(path.join(directory, name));
			if (recipe && matches(recipe, name.replace(/\.start\.json$/, "")))
				return recipe;
		}
	} catch {
		// None was started here yet.
	}
	return null;
}

export function readClaudeRecipe(file: string): ClaudeRecipe | null {
	try {
		const recipe = JSON.parse(fs.readFileSync(file, "utf8")) as ClaudeRecipe;
		return Array.isArray(recipe.args) && Array.isArray(recipe.tools)
			? recipe
			: null;
	} catch {
		return null;
	}
}
