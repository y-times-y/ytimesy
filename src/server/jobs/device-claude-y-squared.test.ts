import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { LocalBrowserLink } from "#/domain/local-browser";

vi.mock("../adapters/database", () => ({
	database: () => {
		throw new Error("no database in this test");
	},
}));

import { ySquaredPort } from "../adapters/turn-box-y-squared-port";
import { runClaudeCodeOnComputer } from "./device-claude-code";

/**
 * A computer's Y² on a Claude Code model (docs/local-execution.md): the CLI
 * is a fake that reads --mcp-config like the real one and calls Y²'s tools.
 * The tools run for real (y-squared-tools.ts, onComputer) over the box port,
 * and the edge's side of the port is the real `ySquaredPort` with the chats'
 * places in memory, so what is refused here is what the edge refuses.
 */
const USER = "u1";
const Y2 = "11111111-1111-4111-8111-111111111111";
const HERE = "33333333-3333-4333-8333-333333333333";
const CLOUD = "44444444-4444-4444-8444-444444444444";
const OTHER = "55555555-5555-4555-8555-555555555555";
const LOCAL = "local/claude-code/claude-opus-5-5";

const paths: string[] = [];
afterEach(() => {
	for (const entry of paths.splice(0))
		fs.rmSync(entry, { recursive: true, force: true });
});
const temp = (name: string) => {
	const folder = fs.mkdtempSync(path.join(os.tmpdir(), name));
	paths.push(folder);
	return folder;
};

const FAKE_CLAUDE = `#!/usr/bin/env node
const fs = require('node:fs');
const args = process.argv.slice(2);
const after = (flag) => { const index = args.indexOf(flag); return index >= 0 ? args[index + 1] : ''; };
const server = JSON.parse(fs.readFileSync(after('--mcp-config'), 'utf8')).mcpServers.ytimesy;
let id = 0;
const call = (method, params) => fetch(server.url, { method: 'POST', headers: { 'content-type': 'application/json', ...server.headers }, body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }).then(r => r.json());
const tool = async (name, args) => (await call('tools/call', { name, arguments: args })).result.content.map(c => c.text).join('');
(async () => {
  const list = await call('tools/list', {});
  const note = {
    tools: list.result.tools.map(t => t.name),
    threads: await tool('threads', {}),
    toCloud: await tool('message_thread', { id: process.env.CLOUD_ID, text: 'go on', mode: 'queue' }),
    toOther: await tool('message_thread', { id: process.env.OTHER_ID, text: 'go on', mode: 'queue' }),
    toHere: await tool('message_thread', { id: process.env.HERE_ID, text: 'go on', mode: 'queue' }),
    flags: { tools: after('--tools'), disallowed: after('--disallowedTools'), strict: args.includes('--strict-mcp-config'), system: after('--system-prompt'), slash: args.includes('--disable-slash-commands') },
    resume: after('--resume'),
    prompt: fs.readFileSync(0, 'utf8'),
    cwd: process.cwd(),
    mds: process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS,
  };
  console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(note), session_id: '11111111-1111-4111-8111-111111111111' }));
})();
`;

type Place =
	| { place: "cloud" }
	| { place: "device"; deviceId: string; folder: string };

function world(options: { y2: Place }) {
	const places: Record<string, Place> = {
		[Y2]: options.y2,
		[HERE]: { place: "device", deviceId: "d1", folder: "/work/app" },
		[OTHER]: { place: "device", deviceId: "d2", folder: "/work/other" },
		[CLOUD]: { place: "cloud" },
	};
	const chat = (id: string, extra: Record<string, unknown> = {}) => ({
		id,
		projectId: "p1",
		parentSessionId: null,
		agentRole: null,
		harness: "api",
		listedModelId: LOCAL,
		title: `chat ${id.slice(0, 4)}`,
		turnStatus: "idle",
		workingSince: null,
		updatedAt: "2026-12-01T00:00:00.000Z",
		createdAt: "2026-12-01T00:00:00.000Z",
		...extra,
	});
	const chats: Record<string, ReturnType<typeof chat>> = {
		[Y2]: chat(Y2, { chatRole: "y2" }),
		[HERE]: chat(HERE, { workingSince: "2026-12-01T00:00:00.000Z" }),
		[CLOUD]: chat(CLOUD, { listedModelId: "gpt-6.2-sol" }),
		[OTHER]: chat(OTHER),
	};
	const sent: unknown[][] = [];
	const crewRow = (id: string) => ({
		sessionId: id,
		title: chats[id]?.title,
		state: id === HERE ? "working" : "finished",
		waitingOn: null,
		prUrl: null,
		lastReply: `reply of ${id.slice(0, 4)}`,
		lastRequest: "do it",
		updatedAt: Date.parse("2026-12-01T00:00:00Z"),
		createdAt: Date.parse("2026-12-01T00:00:00Z"),
		lastActiveAt: Date.parse("2026-12-01T00:00:00Z"),
		workingSince: id === HERE ? Date.parse("2026-12-01T00:00:00Z") : null,
	});
	const crew = {
		list: async () => ({
			rows: [HERE, CLOUD, OTHER].map(crewRow),
			reconciled: true,
		}),
		thread: async (id: string) => (chats[id] ? crewRow(id) : null),
		reconcile: async () => undefined,
		noteY2Sent: async () => undefined,
		noteWaiting: async () => undefined,
	};
	const mode = () =>
		places[Y2]?.place === "device"
			? {
					enabled: true,
					ySquaredId: "cloud-y2",
					computers: [{ id: Y2, deviceId: "d1" }],
				}
			: { enabled: true, ySquaredId: Y2, computers: [] };
	const run = {
		crew: () => crew,
		list: async () => [HERE, CLOUD, OTHER, Y2].map((id) => chats[id]),
		metadata: async (_user: string, id: string) => chats[id] ?? null,
		deviceChats: async (_user: string, device: string, ids: string[]) =>
			new Set(
				ids.filter((id) => {
					const place = places[id];
					return place?.place === "device" && place.deviceId === device;
				}),
			),
		threadExtras: async () => [],
		send: async (...args: unknown[]) => {
			sent.push(args);
			return { turnStatus: "running" };
		},
		// The computer runs the threads' own model.
		models: async () => ({
			enabled: true,
			failover: false,
			models: [
				{
					id: LOCAL,
					label: "Local model",
					harness: "api",
					route: "OpenAI on this computer",
					tier: null,
					reasoning: [],
					speeds: [],
					usable: true,
				},
			],
		}),
		now: () => Date.parse("2026-12-02T00:00:00Z"),
	} as never;
	const turn = { id: "turn-1", user_id: USER, session_id: Y2 };
	const ports: string[] = [];
	const session = (history: unknown[], model = "opus") =>
		({
			turn: { ...turn, model_id: model },
			history: async () => ({
				items: [],
				messages: history,
			}),
			port: async (op: string, args: unknown) => {
				ports.push(op);
				if (op === "sessionMetadata") return chats[Y2];
				if (op === "projectYMode") return mode();
				if (op === "ySquared") {
					const call = args as { dep: string; args: unknown[] };
					return JSON.parse(
						JSON.stringify(
							(await ySquaredPort(
								turn as never,
								call.dep as never,
								JSON.parse(JSON.stringify(call.args)),
								{
									run,
									machines: () => ({}) as never,
									owner: (async (_u: string, id: string) =>
										chats[id] ?? null) as never,
									placement: (async (_u: string, id: string) =>
										places[id] ?? { place: "cloud" }) as never,
									yMode: (async () => mode()) as never,
								},
							)) ?? null,
						),
					);
				}
				throw new Error(`unexpected port ${op}`);
			},
			renew: async () => "ok",
			publishProgress: () => undefined,
			finalize: async (...args: unknown[]) => {
				finalized.push(args);
				return "completed";
			},
			edgeOrigin: () => "https://edge.test",
			adapters: () => ({}),
			modelSdkSettings: () => ({}),
			renewedWithin: () => false,
		}) as never;
	const finalized: unknown[][] = [];
	return { sent, ports, finalized, session };
}

function fixture() {
	const home = temp("ytimesy-y2-home-");
	const bin = path.join(temp("ytimesy-y2-bin-"), "claude");
	fs.writeFileSync(bin, FAKE_CLAUDE, { mode: 0o755 });
	return {
		home,
		bin,
		options: (extra: Record<string, unknown> = {}) => ({
			allowed: () => true,
			bin,
			pollMs: 50,
			env: {
				...process.env,
				HOME: home,
				YTIMESY_STATE_DIR: path.join(home, "state"),
				HERE_ID: HERE,
				CLOUD_ID: CLOUD,
				OTHER_ID: OTHER,
			},
			...extra,
		}),
	};
}

describe("a computer's Y² on a Claude Code model", () => {
	it("gets Y²'s tools over MCP, no CLI tools, an empty folder; its calls reach the service with the computer's rules", async () => {
		const world1 = world({
			y2: { place: "device", deviceId: "d1", folder: "/work/app" },
		});
		const f = fixture();
		const browser: LocalBrowserLink = {
			turn: () => {
				throw new Error("Y² has no browser");
			},
		};
		const outcome = await runClaudeCodeOnComputer(
			world1.session([{ role: "user", content: "tell me what is going on" }]),
			f.options({ browser }),
		);
		expect(outcome).toBe("completed");
		const [, items, messages] = world1.finalized[0] as [
			string,
			{ kind: string; tool?: string }[],
			{ role: string; content: string }[],
		];
		const note = JSON.parse(messages.at(-1)?.content ?? "{}");
		// Y²'s tools, named as the API route names them (called as mcp__ytimesy__<name>).
		for (const name of [
			"threads",
			"thread",
			"start_thread",
			"message_thread",
			"retry_thread",
			"set_thread_model",
			"list_models",
			"read_canvas",
			"show_canvas",
			"reuse_candidates",
			"stop_thread",
			"ask_user",
		])
			expect(note.tools).toContain(name);
		expect(note.tools).not.toContain("browser_open");
		// The CLI's own tools are off and the prompt is Y²'s.
		expect(note.flags).toMatchObject({
			tools: "",
			strict: true,
			slash: true,
		});
		for (const name of ["Bash", "Edit", "Write", "Read", "WebFetch"])
			expect(note.flags.disallowed.split(",")).toContain(name);
		expect(note.flags.system).toContain("You are Y²");
		expect(note.flags.system).toContain("mcp__ytimesy__");
		// An empty folder of its own, never the user's repository; no CLAUDE.md read in.
		expect(note.cwd).toContain(path.join(f.home, "state", "y-squared", Y2));
		expect(fs.readdirSync(note.cwd)).toEqual([]);
		expect(note.mds).toBe("1");
		// The threads on this computer only: the cloud thread and another
		// computer's are not shown.
		expect(note.threads).toContain("chat 3333");
		expect(note.threads).not.toContain("chat 4444");
		expect(note.threads).not.toContain("chat 5555");
		// A cloud thread and another computer's thread are refused; this computer's is sent.
		expect(world1.sent).toHaveLength(1);
		expect(JSON.stringify(world1.sent[0])).toContain(HERE);
		expect(note.toCloud).toContain("No such thread");
		expect(note.toOther).toContain("No such thread");
		expect(note.toHere).toContain("Sent to");
		expect(note.toHere).not.toBe(note.toCloud);
		// No workspace: the chat's folder is never read, nothing is committed.
		expect(world1.ports).not.toContain("devicePlacement");
		// The chat shows Y²'s calls.
		expect(
			items
				.filter((item) => item.kind === "dynamicToolCall")
				.map((i) => i.tool),
		).toEqual(expect.arrayContaining(["threads", "message_thread"]));
		// The loopback server's private config is gone with the turn.
		expect(
			fs
				.readdirSync(os.tmpdir())
				.filter((name) => name.startsWith("ytimesy-y2-mcp-")),
		).toEqual([]);
	}, 30_000);

	it("runs a wake (a turn queued by the wake gate) as Y², resuming its own session", async () => {
		const first = world({
			y2: { place: "device", deviceId: "d1", folder: "/work/app" },
		});
		const f = fixture();
		const options = f.options();
		await runClaudeCodeOnComputer(
			first.session([{ role: "user", content: "what is going on" }]),
			options,
		);
		const wake = world({
			y2: { place: "device", deviceId: "d1", folder: "/work/app" },
		});
		const outcome = await runClaudeCodeOnComputer(
			wake.session([
				{ role: "user", content: "what is going on" },
				{ role: "assistant", content: "One thread is working." },
				{ role: "user", content: "Wake: chat 3333 finished a turn." },
			]),
			options,
		);
		expect(outcome).toBe("completed");
		const note = JSON.parse(
			(wake.finalized[0] as [string, unknown, { content: string }[]])[2].at(-1)
				?.content ?? "{}",
		);
		expect(note.resume).toBe("11111111-1111-4111-8111-111111111111");
		expect(note.prompt).toContain("Wake: chat 3333 finished a turn.");
		expect(note.tools).toContain("threads");
		expect(note.flags.tools).toBe("");
		expect(note.cwd).toContain(path.join("y-squared", Y2));
	}, 30_000);

	it("does not run a Y² the database places in the cloud", async () => {
		const world2 = world({ y2: { place: "cloud" } });
		const f = fixture();
		const outcome = await runClaudeCodeOnComputer(
			world2.session([{ role: "user", content: "what is going on" }]),
			f.options(),
		);
		expect(outcome).toBe("failed");
		expect(JSON.stringify(world2.finalized[0])).toContain(
			"not placed on this computer",
		);
		expect(world2.sent).toHaveLength(0);
	}, 30_000);

	it("fails closed when the chat's role cannot be read", async () => {
		const world3 = world({
			y2: { place: "device", deviceId: "d1", folder: "/work/app" },
		});
		const f = fixture();
		const session = world3.session([{ role: "user", content: "hi" }]) as {
			port: (op: string, args: unknown) => Promise<unknown>;
		};
		const original = session.port;
		session.port = async (op, args) => {
			if (op === "projectYMode") throw new Error("edge down");
			return original(op, args);
		};
		const outcome = await runClaudeCodeOnComputer(
			session as never,
			f.options(),
		);
		expect(outcome).toBe("failed");
		expect(JSON.stringify(world3.finalized[0])).toContain("could not be read");
	}, 30_000);
});

/**
 * Opt-in, with the real `claude` CLI (the person's own plan, one short prompt):
 * YTIMESY_LIVE_CLAUDE_Y2=1 pnpm vitest run src/server/jobs/device-claude-y-squared.test.ts
 * The edge is the in-memory one above; nothing else is touched.
 */
describe.skipIf(!process.env.YTIMESY_LIVE_CLAUDE_Y2)(
	"a computer's Y² with the real claude CLI",
	() => {
		it("calls threads and answers from them", async () => {
			const live = world({
				y2: { place: "device", deviceId: "d1", folder: "/work/app" },
			});
			const home = temp("ytimesy-y2-live-");
			const outcome = await runClaudeCodeOnComputer(
				live.session(
					[{ role: "user", content: "tell me what is going on" }],
					process.env.YTIMESY_LIVE_CLAUDE_Y2_MODEL ?? "haiku",
				),
				{
					allowed: () => true,
					pollMs: 200,
					env: {
						...process.env,
						YTIMESY_STATE_DIR: path.join(home, "state"),
					},
				},
			);
			const [, items, messages] = live.finalized[0] as [
				string,
				{ kind: string; tool?: string }[],
				{ role: string; content: string }[],
			];
			fs.writeFileSync(
				path.join(home, "live.json"),
				JSON.stringify({ outcome, items, messages }, null, 2),
			);
			fs.writeFileSync(
				process.env.YTIMESY_LIVE_CLAUDE_Y2 ?? "",
				JSON.stringify({ outcome, items, messages }, null, 2),
			);
			expect(outcome).toBe("completed");
			expect(
				items
					.filter((item) => item.kind === "dynamicToolCall")
					.map((i) => i.tool),
			).toContain("threads");
			expect(messages.at(-1)?.content).toContain("chat 3333");
		}, 180_000);
	},
);
