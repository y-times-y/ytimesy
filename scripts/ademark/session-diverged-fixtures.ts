// Synthetic sessions that can grow, for session-diverged-proof.ts: one per tool, in the tool's own format
// (a JSONL file for two of them, a SQLite database for the third). Never a real session.
import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import {
	claudeFile,
	setMtime,
	writeJsonl,
} from "../../src/local-sessions/test-fixtures";

export type GrowableSession = {
	/** The agent as the list names it. */
	readonly agent: "claude" | "codex" | "opencode";
	/** The agent's name in the row's line ("Newer in ..."). */
	readonly name: string;
	readonly title: string;
	/** The original goes on in its own tool: `turns` more turns from turn `from`. */
	grow(from: number, turns: number): void;
};

/** What the user says in turn `t`, and what the tool answers: the proof looks for these. */
export const userText = (title: string, t: number) =>
	t === 0 ? title : `Original follow-up ${t} on ${title}`;
export const answerText = (title: string, t: number) =>
	`Original answer ${t} for ${title}.`;

const stamp = (t: number) =>
	new Date(Date.UTC(2026, 10, 1, 0, 0, t)).toISOString();

export function claudeSession(
	home: string,
	cwd: string,
	id: string,
	title: string,
	turns: number,
	ageMinutes: number,
): GrowableSession {
	const file = claudeFile(home, cwd, id);
	const records = (from: number, count: number) => {
		const envelope = (extra: object) => ({
			cwd,
			sessionId: id,
			version: "2.1.296",
			gitBranch: "main",
			isSidechain: false,
			userType: "external",
			entrypoint: "cli",
			...extra,
		});
		const list: object[] = [];
		for (let t = from; t < from + count; t++) {
			list.push(
				envelope({
					type: "user",
					message: { role: "user", content: userText(title, t) },
					timestamp: stamp(t * 2),
				}),
			);
			list.push(
				envelope({
					type: "assistant",
					message: {
						id: `m${t}`,
						model: "claude-test-1",
						role: "assistant",
						content: [{ type: "text", text: answerText(title, t) }],
					},
					timestamp: stamp(t * 2 + 1),
				}),
			);
		}
		return list;
	};
	writeJsonl(file, records(0, turns));
	setMtime(file, Date.now() - ageMinutes * 60_000);
	return {
		agent: "claude",
		name: "Claude Code",
		title,
		grow: (from, count) =>
			appendFileSync(
				file,
				`${records(from, count)
					.map((record) => JSON.stringify(record))
					.join("\n")}\n`,
			),
	};
}

export function codexSession(
	home: string,
	cwd: string,
	id: string,
	title: string,
	turns: number,
	ageMinutes: number,
): GrowableSession {
	const file = join(
		home,
		".codex",
		"sessions",
		"2026",
		"11",
		"01",
		`rollout-2026-11-01T00-00-00-${id}.jsonl`,
	);
	const message = (t: number, role: "user" | "assistant", text: string) => ({
		timestamp: stamp(t),
		type: "response_item",
		payload: {
			type: "message",
			role,
			...(role === "assistant" ? { phase: "final_answer" } : {}),
			content: [{ type: role === "user" ? "input_text" : "output_text", text }],
		},
	});
	const records = (from: number, count: number) => {
		const list: object[] = [];
		for (let t = from; t < from + count; t++) {
			list.push(message(t * 2 + 2, "user", userText(title, t)));
			list.push(message(t * 2 + 3, "assistant", answerText(title, t)));
		}
		return list;
	};
	writeJsonl(file, [
		{
			timestamp: stamp(0),
			type: "session_meta",
			payload: {
				id,
				cwd,
				cli_version: "0.161.0",
				originator: "codex_exec",
				git: { branch: "main", commit_hash: "abc" },
				base_instructions: { text: "You are a coding agent." },
				timestamp: stamp(0),
			},
		},
		{
			timestamp: stamp(1),
			type: "turn_context",
			payload: { cwd, model: "gpt-test" },
		},
		...records(0, turns),
	]);
	setMtime(file, Date.now() - ageMinutes * 60_000);
	return {
		agent: "codex",
		name: "Codex",
		title,
		grow: (from, count) =>
			appendFileSync(
				file,
				`${records(from, count)
					.map((record) => JSON.stringify(record))
					.join("\n")}\n`,
			),
	};
}

/** A session in the SQLite store (`opencode.db`): rows are added and the session's own updated time moves, as the tool does. */
export function opencodeSession(
	home: string,
	cwd: string,
	id: string,
	title: string,
	turns: number,
	ageMinutes: number,
): GrowableSession {
	const databasePath = join(home, ".local", "share", "opencode", "opencode.db");
	mkdirSync(dirname(databasePath), { recursive: true });
	const sqlite = process.getBuiltinModule(
		"node:sqlite",
	) as typeof import("node:sqlite");
	const write = (from: number, count: number, at: number, create: boolean) => {
		const database = new sqlite.DatabaseSync(databasePath);
		try {
			database.exec(`
				CREATE TABLE IF NOT EXISTS session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL,
					version TEXT NOT NULL, model TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
				CREATE TABLE IF NOT EXISTS message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
					time_updated INTEGER NOT NULL, data TEXT NOT NULL);
				CREATE TABLE IF NOT EXISTS part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
					time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
			`);
			if (create)
				database
					.prepare(
						"INSERT INTO session (id, parent_id, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
					)
					.run(id, null, cwd, title, "1.18.32", at - 60_000, at);
			const message = database.prepare(
				"INSERT INTO message VALUES (?, ?, ?, ?, ?)",
			);
			const part = database.prepare(
				"INSERT INTO part VALUES (?, ?, ?, ?, ?, ?)",
			);
			for (let t = from; t < from + count; t++) {
				const base = at - 50_000 + t * 2_000;
				const add = (n: number, role: string, text: string) => {
					const messageId = `msg_${id}_${String(t).padStart(3, "0")}_${n}`;
					message.run(
						messageId,
						id,
						base + n * 1_000,
						base + n * 1_000,
						JSON.stringify(
							role === "user"
								? { role }
								: { role, providerID: "p", modelID: "m" },
						),
					);
					part.run(
						`prt_${id}_${String(t).padStart(3, "0")}_${n}`,
						messageId,
						id,
						base + n * 1_000,
						base + n * 1_000,
						JSON.stringify({ type: "text", text }),
					);
				};
				add(0, "user", userText(title, t));
				add(1, "assistant", answerText(title, t));
			}
			database
				.prepare("UPDATE session SET time_updated=? WHERE id=?")
				.run(at, id);
		} finally {
			database.close();
		}
	};
	write(0, turns, Date.now() - ageMinutes * 60_000, true);
	return {
		agent: "opencode",
		name: "OpenCode",
		title,
		grow: (from, count) => write(from, count, Date.now(), false),
	};
}
