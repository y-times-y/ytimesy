import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildImportedHistory } from "../../../../src/local-sessions/import-items.ts";
import {
	type AgentFixtureHome,
	createAgentFixtureHome,
} from "../../../../src/local-sessions/test-fixture-home.ts";
import { claudeFile } from "../../../../src/local-sessions/test-fixtures.ts";
import { AGENT_TOOLS } from "../../../../src/local-sessions/types.ts";
import {
	createAgentSessionService,
	discoverTool,
	parseAgentSessionsRequest,
} from "./agent-sessions.ts";

let world: AgentFixtureHome;
beforeEach(() => {
	// Where set (a GitHub Linux runner), the readers look there, not in the fixture's home.
	for (const name of ["XDG_CONFIG_HOME", "CURSOR_CONFIG_DIR"])
		vi.stubEnv(name, undefined);
	world = createAgentFixtureHome();
});
afterEach(() => {
	world.cleanup();
	vi.unstubAllEnvs();
});

const service = (
	overrides: Partial<Parameters<typeof createAgentSessionService>[0]> = {},
) =>
	createAgentSessionService({
		home: world.home,
		discover: async (tool) => discoverTool(world.home, tool),
		read: async (ref) => buildImportedHistory(ref, { home: world.home }),
		planFolder: (folder) => ({
			kind: fs.existsSync(folder) ? "exists" : "create",
			folder,
			fallback: false,
		}),
		...overrides,
	});

describe("the order agents are read in", () => {
	it("starts with the slowest store, so the scan ends with it and not after it", async () => {
		const started: string[] = [];
		await service({
			discover: async (tool) => {
				started.push(tool);
				return discoverTool(world.home, tool);
			},
		}).list();
		expect(started[0]).toBe("cursor");
		expect([...started].sort()).toEqual([...AGENT_TOOLS].sort());
	});
});

describe("listing the sessions on this computer", () => {
	it("finds a session for every supported agent, with the fields the list shows", async () => {
		const answer = await service().list();
		expect(answer.problems).toEqual([]);
		const agents = new Set(answer.sessions.map((row) => row.agent));
		expect([...agents].sort()).toEqual([
			"claude",
			"codex",
			"cursor",
			"gemini",
			"grok",
			"opencode",
			"pi",
		]);
		const claude = answer.sessions.find((row) => row.agent === "claude");
		expect(claude).toMatchObject({
			folder: world.repo,
			branch: "feature-x",
			messages: expect.any(Number),
		});
		expect(claude?.updatedAt).toBeGreaterThan(0);
		// Newest first.
		const times = answer.sessions.map((row) => row.updatedAt);
		expect(times).toEqual([...times].sort((a, b) => b - a));
	});

	it("shows folders under the home as ~/ and gives the page only opaque ids", async () => {
		const answer = await service().list();
		const plain = answer.sessions.find((row) => row.folder === world.plain);
		expect(plain?.display).toBe("~/notes");
		for (const row of answer.sessions) {
			expect(row.id).toMatch(/^[0-9a-f]{24}$/);
			expect(JSON.stringify(row)).not.toContain(".jsonl");
			expect(JSON.stringify(row)).not.toContain("opencode.db");
		}
	});

	it("keeps the reference to an id inside the app and resolves only ids it listed", async () => {
		const sessions = service();
		const answer = await sessions.list();
		const first = answer.sessions[0];
		expect(first).toBeDefined();
		expect(sessions.ref(first?.id)?.id).toBeTruthy();
		for (const bad of [
			"../../etc/passwd",
			"",
			5,
			null,
			"ffffffffffffffffffffffff",
		])
			expect(sessions.ref(bad)).toBeUndefined();
	});

	it("reports one short line for an agent that fails and lists the others", async () => {
		const answer = await service({
			discover: async (tool) => {
				if (tool === "codex") throw new Error(`secret ${world.home}/x`);
				return discoverTool(world.home, tool);
			},
		}).list();
		expect(answer.problems).toEqual([
			{ agent: "codex", message: "Could not read Codex sessions." },
		]);
		expect(JSON.stringify(answer.problems)).not.toContain(world.home);
		expect(answer.sessions.some((row) => row.agent === "claude")).toBe(true);
		expect(answer.sessions.some((row) => row.agent === "codex")).toBe(false);
	});

	it("says an agent ran out of time without failing the list", async () => {
		const answer = await service({
			discover: async (tool) => {
				if (tool === "opencode") throw new Error("timeout");
				return discoverTool(world.home, tool);
			},
		}).list();
		expect(answer.problems).toEqual([
			{ agent: "opencode", message: "OpenCode took too long to read." },
		]);
	});

	it("reads an agent whose store is corrupt as a problem, not a crash", async () => {
		const database = path.join(
			world.home,
			".local",
			"share",
			"opencode",
			"opencode.db",
		);
		fs.writeFileSync(database, "not a database");
		const answer = await service().list();
		expect(answer.sessions.some((row) => row.agent === "claude")).toBe(true);
		expect(answer.sessions.some((row) => row.agent === "opencode")).toBe(false);
	});

	it("skips a corrupt transcript file and keeps the rest of the agent's sessions", async () => {
		const broken = claudeFile(world.home, world.repo, "broken");
		fs.writeFileSync(broken, "{{{ not json\n\u0000\u0000");
		const answer = await service().list();
		expect(answer.sessions.some((row) => row.agent === "claude")).toBe(true);
	});

	it("caches a list briefly and reads again on refresh", async () => {
		let reads = 0;
		let clock = 1_000;
		const sessions = service({
			now: () => clock,
			ttlMs: 20_000,
			discover: async (tool) => {
				reads++;
				return discoverTool(world.home, tool);
			},
		});
		await sessions.list();
		const first = reads;
		expect(first).toBe(AGENT_TOOLS.length);
		clock += 5_000;
		await sessions.list({ query: "x" });
		expect(reads).toBe(first);
		await sessions.list({ refresh: true });
		expect(reads).toBe(first * 2);
		clock += 25_000;
		await sessions.list();
		expect(reads).toBe(first * 3);
	});

	it("shares one read between lists asked together", async () => {
		let reads = 0;
		const sessions = service({
			discover: async (tool) => {
				reads++;
				return discoverTool(world.home, tool);
			},
		});
		await Promise.all([sessions.list(), sessions.list(), sessions.list()]);
		expect(reads).toBe(AGENT_TOOLS.length);
	});

	it("filters by query over title, folder, branch and agent", async () => {
		const sessions = service();
		const all = await sessions.list();
		const byBranch = await sessions.list({ query: "feature-x" });
		expect(byBranch.sessions.length).toBeGreaterThan(0);
		expect(byBranch.sessions.every((row) => row.branch === "feature-x")).toBe(
			true,
		);
		const none = await sessions.list({ query: "zzzz-nothing" });
		expect(none.sessions).toEqual([]);
		expect(all.sessions.length).toBeGreaterThan(none.sessions.length);
	});

	it("never opens an auth or credential file while listing", async () => {
		const secret = "sk-test-secret-value";
		for (const file of [
			path.join(world.home, ".codex", "auth.json"),
			path.join(world.home, ".claude", ".credentials.json"),
			path.join(world.home, ".gemini", "oauth_creds.json"),
			path.join(world.home, ".local", "share", "opencode", "auth.json"),
		]) {
			fs.mkdirSync(path.dirname(file), { recursive: true });
			fs.writeFileSync(file, JSON.stringify({ token: secret }));
		}
		const opened: string[] = [];
		const original = fs.openSync;
		const originalRead = fs.readFileSync;
		(fs as { openSync: unknown }).openSync = (
			file: unknown,
			...rest: unknown[]
		) => {
			opened.push(String(file));
			return (original as (...args: unknown[]) => number)(file, ...rest);
		};
		(fs as { readFileSync: unknown }).readFileSync = (
			file: unknown,
			...rest: unknown[]
		) => {
			opened.push(String(file));
			return (originalRead as (...args: unknown[]) => unknown)(file, ...rest);
		};
		try {
			const answer = await service().list();
			expect(JSON.stringify(answer)).not.toContain(secret);
		} finally {
			(fs as { openSync: unknown }).openSync = original;
			(fs as { readFileSync: unknown }).readFileSync = originalRead;
		}
		expect(
			opened.filter((file) =>
				/(auth\.json|credentials|oauth_creds|\.netrc|keychain)/i.test(file),
			),
		).toEqual([]);
	});
});

describe("the page's request", () => {
	it("keeps only a bounded query and refresh", () => {
		expect(
			parseAgentSessionsRequest({ query: "fix", refresh: true, extra: 1 }),
		).toEqual({
			query: "fix",
			refresh: true,
		});
		expect(parseAgentSessionsRequest({ query: "x".repeat(201) })).toEqual({});
		expect(parseAgentSessionsRequest("../etc")).toEqual({});
		expect(parseAgentSessionsRequest(null)).toEqual({});
	});
});

describe("preparing one session to continue", () => {
	const claudeRow = async (sessions: ReturnType<typeof service>) =>
		(await sessions.list()).sessions.find((row) => row.agent === "claude");

	it("reads the whole session once, tells the page only counts and names, and hands the history over once", async () => {
		const sessions = service();
		const row = await claudeRow(sessions);
		const answer = await sessions.prepare(row?.id);
		expect(answer.ok).toBe(true);
		if (!answer.ok) return;
		expect(answer.prepared).toMatchObject({
			agent: "claude",
			messages: expect.any(Number),
			folder: world.repo,
			folderGone: false,
			folderNote: null,
			trimmed: false,
		});
		// No history rides on the preview.
		expect(JSON.stringify(answer.prepared)).not.toContain("fix the parser");
		const taken = sessions.take(answer.prepared.importId);
		expect(taken?.items.length).toBeGreaterThan(3);
		expect(taken?.source).toBe("Claude Code");
		expect(sessions.take(answer.prepared.importId)).toBeUndefined();
	});

	it("hands over the moment the read began: what was written before it is in the history, whatever the list said", async () => {
		let clock = 5_000;
		const sessions = service({
			now: () => clock,
			read: async (ref) => {
				// The read takes a while; the moment is taken before it.
				clock += 900;
				return buildImportedHistory(ref, { home: world.home });
			},
		});
		const row = await claudeRow(sessions);
		clock = 9_000;
		const answer = await sessions.prepare(row?.id);
		if (!answer.ok) throw new Error("not ok");
		expect(sessions.take(answer.prepared.importId)?.readAt).toBe(9_000);
	});

	it("hands over the session's key and time, so its chat id is the bulk import's (a second choice is the same chat)", async () => {
		const sessions = service();
		const row = await claudeRow(sessions);
		const answer = await sessions.prepare(row?.id);
		if (!answer.ok || !row) throw new Error("not ok");
		const taken = sessions.take(answer.prepared.importId);
		expect(taken?.sessionKey).toBe(row.id);
		expect(taken?.originalUpdatedAt).toBe(row.updatedAt);
		const again = await sessions.prepare(row.id);
		if (!again.ok) throw new Error("not ok");
		expect(sessions.take(again.prepared.importId)?.sessionKey).toBe(row.id);
	});

	it("keeps one prepared session: choosing another replaces the first", async () => {
		const sessions = service();
		const list = (await sessions.list()).sessions;
		const first = await sessions.prepare(list[0]?.id);
		const second = await sessions.prepare(list[1]?.id);
		if (!first.ok || !second.ok) throw new Error("not ok");
		expect(sessions.take(first.prepared.importId)).toBeUndefined();
		expect(sessions.take(second.prepared.importId)).toBeDefined();
	});

	it("marks a gone folder as one the first message creates, uses the planned place with a one-line note, and refuses an unusable folder", async () => {
		const prepareWith = async (
			planFolder: NonNullable<
				Parameters<typeof createAgentSessionService>[0]["planFolder"]
			>,
		) => {
			const sessions = service({ planFolder });
			return sessions.prepare((await claudeRow(sessions))?.id);
		};
		const gone = await prepareWith((folder) => ({
			kind: "create",
			folder,
			fallback: false,
		}));
		expect(gone.ok && gone.prepared.folderGone).toBe(true);
		expect(gone.ok && gone.prepared.folderNote).toBeNull();
		const elsewhere = await prepareWith(() => ({
			kind: "create",
			folder: `${world.home}/ytimesy/app`,
			fallback: true,
		}));
		expect(elsewhere.ok && elsewhere.prepared.folder).toBe(
			`${world.home}/ytimesy/app`,
		);
		expect(elsewhere.ok && elsewhere.prepared.folderNote).toBe(
			"Works in ~/ytimesy/app.",
		);
		const refused = await prepareWith(() => ({
			kind: "refused",
			message: "System folders are off limits.",
		}));
		expect(refused).toEqual({
			ok: false,
			reason: "unreadable",
			message: "System folders are off limits.",
		});
	});

	it("refuses unknown ids and unreadable sessions", async () => {
		const sessions = service();
		await claudeRow(sessions);
		for (const bad of ["../../etc/passwd", 7, undefined])
			expect(await sessions.prepare(bad)).toMatchObject({
				ok: false,
				reason: "unknown",
			});
		const broken = service({
			read: async () => {
				throw new Error(`boom ${world.home}`);
			},
		});
		await broken.list();
		const answer = await broken.prepare((await broken.list()).sessions[0]?.id);
		expect(answer).toEqual({
			ok: false,
			reason: "unreadable",
			message: "Could not read that session.",
		});
	});

	it("expires a prepared session after half an hour", async () => {
		let clock = 0;
		const sessions = service({ now: () => clock });
		const row = await claudeRow(sessions);
		const answer = await sessions.prepare(row?.id);
		if (!answer.ok) throw new Error("not ok");
		clock += 31 * 60_000;
		expect(sessions.take(answer.prepared.importId)).toBeUndefined();
	});
});
