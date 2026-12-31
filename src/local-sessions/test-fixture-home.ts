// A throwaway HOME with one fake session for every supported agent, for tests of
// the desktop's session list and import. Synthetic content only.
import fs from "node:fs";
import path from "node:path";
import { encodePiSessionDirectory } from "./pi.ts";
import {
	claude21Records,
	claudeFile,
	codexItemModeRecords,
	createFixtureWorld,
	type FixtureWorld,
	grokUpdates,
	piRecords,
	writeJsonl,
} from "./test-fixtures.ts";
import {
	addCursorWorkspace,
	bubbleComposer,
	createCursorApp,
	geminiJsonlRecords,
	geminiProject,
	writeCursorAgentChat,
	writeGeminiJsonl,
} from "./test-fixtures-stores.ts";

export function writeOpencodeFixture(home: string, directory: string) {
	const databasePath = path.join(
		home,
		".local",
		"share",
		"opencode",
		"opencode.db",
	);
	fs.mkdirSync(path.dirname(databasePath), { recursive: true });
	const sqlite = process.getBuiltinModule(
		"node:sqlite",
	) as typeof import("node:sqlite");
	const database = new sqlite.DatabaseSync(databasePath);
	database.exec(`
		CREATE TABLE session (id TEXT PRIMARY KEY, parent_id TEXT, directory TEXT NOT NULL, title TEXT NOT NULL,
			version TEXT NOT NULL, model TEXT, time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, time_archived INTEGER);
		CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT NOT NULL, time_created INTEGER NOT NULL,
			time_updated INTEGER NOT NULL, data TEXT NOT NULL);
		CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT NOT NULL, session_id TEXT NOT NULL,
			time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL);
	`);
	database
		.prepare(
			"INSERT INTO session (id, parent_id, directory, title, version, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.run(
			"ses_1",
			null,
			directory,
			"New session - 2026-05-01T00:00:00.000Z",
			"1.18.32",
			1_700_000_000_000,
			1_700_000_005_000,
		);
	const message = database.prepare(
		"INSERT INTO message VALUES (?, 'ses_1', ?, ?, ?)",
	);
	const part = database.prepare(
		"INSERT INTO part VALUES (?, ?, 'ses_1', 0, 0, ?)",
	);
	message.run("msg_1", 1_700_000_001_000, 1, JSON.stringify({ role: "user" }));
	part.run(
		"prt_1",
		"msg_1",
		JSON.stringify({ type: "text", text: "run the tests" }),
	);
	message.run(
		"msg_2",
		1_700_000_002_000,
		2,
		JSON.stringify({ role: "assistant", providerID: "p", modelID: "m" }),
	);
	part.run(
		"prt_3",
		"msg_2",
		JSON.stringify({
			type: "tool",
			tool: "bash",
			callID: "c1",
			state: {
				status: "completed",
				input: { command: "bun test" },
				output: "pass",
				metadata: { exit: 0 },
			},
		}),
	);
	message.run(
		"msg_4",
		1_700_000_004_000,
		4,
		JSON.stringify({ role: "assistant", modelID: "m", providerID: "p" }),
	);
	part.run(
		"prt_6",
		"msg_4",
		JSON.stringify({ type: "text", text: "All tests pass." }),
	);
	database.close();
}

export type AgentFixtureHome = FixtureWorld & {
	/** Folder used by the Cursor CLI chat (no git). */
	plain: string;
};

/** Writes one session for each of the eight stores into a fresh fixture world. */
export function createAgentFixtureHome(): AgentFixtureHome {
	const world = createFixtureWorld();
	// The stores are looked up under this home, not where the machine says
	// (GitHub's Linux runners set it).
	const configHome = process.env.XDG_CONFIG_HOME;
	delete process.env.XDG_CONFIG_HOME;
	fs.writeFileSync(
		path.join(world.repo, ".git", "config"),
		'[remote "origin"]\n\turl = https://github.com/acme/widgets.git\n',
	);
	fs.writeFileSync(
		path.join(world.repo, ".git", "HEAD"),
		"ref: refs/heads/feature-x\n",
	);
	writeJsonl(
		claudeFile(world.home, world.repo, "c1"),
		claude21Records(world.repo),
	);
	writeJsonl(
		path.join(
			world.home,
			".codex",
			"sessions",
			"2026",
			"02",
			"01",
			"rollout-2026-02-01T00-00-00-item.jsonl",
		),
		codexItemModeRecords(world.repo),
	);
	writeJsonl(
		path.join(
			world.home,
			".pi",
			"agent",
			"sessions",
			encodePiSessionDirectory(world.repo),
			"2026-03-01_pi-1.jsonl",
		),
		piRecords(world.repo),
	);
	const grok = path.join(
		world.home,
		".grok",
		"sessions",
		encodeURIComponent(world.repo),
		"grok-session-1",
	);
	writeJsonl(path.join(grok, "updates.jsonl"), grokUpdates());
	fs.writeFileSync(
		path.join(grok, "summary.json"),
		JSON.stringify({
			info: { id: "grok-session-1", cwd: world.repo },
			generated_title: "Build",
			current_model_id: "grok-x",
		}),
	);
	writeOpencodeFixture(world.home, world.repo);
	writeGeminiJsonl(
		geminiProject(world.home, world.repo, "repo"),
		"session-2026-10-30T10-00-gemsess1.jsonl",
		geminiJsonlRecords(world.repo),
	);
	const plain = path.join(world.home, "notes");
	fs.mkdirSync(plain, { recursive: true });
	writeCursorAgentChat(world.home, plain, "chat-plain");
	const app = createCursorApp(world.home);
	bubbleComposer(app, "comp-bubbles", world.repo);
	addCursorWorkspace(app, "ws1", world.repo, ["comp-bubbles"]);
	return {
		...world,
		plain,
		cleanup() {
			if (configHome !== undefined) process.env.XDG_CONFIG_HOME = configHome;
			world.cleanup();
		},
	};
}
