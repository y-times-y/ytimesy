import { describe, expect, it, vi } from "vitest";
import { computerThreadChoices } from "#/domain/y-squared-local";
import { ySquaredTools } from "./y-squared-tools";

const run = (
	tools: ReturnType<typeof ySquaredTools>,
	name: string,
	input: unknown,
) =>
	(
		tools[name] as {
			execute: (input: unknown, options: unknown) => Promise<string>;
		}
	).execute(input, { toolCallId: "c", messages: [] });

const NOW = Date.parse("2026-12-01T12:00:00Z");
const caps = {
	providers: ["openai"],
	folders: [{ name: "app", path: "/Users/a/app", repo: "a/app" }],
} as never;
const choices = computerThreadChoices(caps, true);
const LOCAL = choices.models[0]?.id as string;

const chat = (id: string, patch: Record<string, unknown> = {}) => ({
	id,
	projectId: "p",
	parentSessionId: null,
	agentRole: null,
	harness: "api",
	listedModelId: LOCAL,
	turnStatus: "idle",
	title: `Thread ${id}`,
	createdAt: "2026-12-01T11:00:00Z",
	updatedAt: "2026-12-01T11:30:00Z",
	...patch,
});

function fixture(options: { onComputer: boolean }) {
	const chats: Record<string, ReturnType<typeof chat>> = {
		onhere: chat("onhere"),
		other: chat("other"),
		cloud: chat("cloud", { listedModelId: "gpt-6-sol", harness: "codex" }),
	};
	const places: Record<
		string,
		{ place: "cloud" } | { place: "device"; deviceId: string | null }
	> = {
		y2: { place: "device", deviceId: "d1" },
		onhere: { place: "device", deviceId: "d1" },
		other: { place: "device", deviceId: "d2" },
		cloud: { place: "cloud" },
	};
	const send = vi.fn(async () => ({
		turnStatus: "running",
		sessionId: "new-thread",
	}));
	const setModel = vi.fn(async () => ({ found: true, lineWritten: true }));
	const models = vi.fn(async () => choices);
	const outcome = vi.fn(async () => null as never);
	const crewKeys: string[] = [];
	const tools = ySquaredTools({
		userId: "u",
		projectId: "p",
		selfId: "y2",
		machines: {} as never,
		modelId: LOCAL,
		harnessId: "api",
		turnId: "turn-1",
		...(options.onComputer ? { onComputer: true } : {}),
		deps: {
			now: () => NOW,
			list: (async () =>
				Object.values(chats).map((c) => ({
					id: c.id,
					title: c.title,
					waitingOn: null,
					workingSince: null,
					updatedAt: null,
				}))) as never,
			crew: (key: string) => {
				crewKeys.push(key);
				return null;
			},
			isYSquared: async (_u: string, id: string) => id === "cloud-y2",
			deviceChats: async (
				_u: string,
				deviceId: string,
				ids: readonly string[],
			) =>
				new Set(
					ids.filter((id) => {
						const place = places[id];
						return place?.place === "device" && place.deviceId === deviceId;
					}),
				),
			metadata: (async (_u: string, id: string) => chats[id] ?? null) as never,
			placeOf: async (_u: string, id: string) => places[id] ?? null,
			localChats: async () => new Set(["onhere", "other"]),
			send: send as never,
			setModel: setModel as never,
			models: models as never,
			outcome: outcome as never,
			threadExtras: async () => [],
		},
	});
	return { tools, send, setModel, models, outcome, crewKeys };
}

describe("Y² on a computer", () => {
	it("reads a local thread in full (its reply and request), not title and state only", async () => {
		const f = fixture({ onComputer: true });
		await run(f.tools, "thread", { id: "onhere" });
		expect(f.outcome).toHaveBeenCalled();
	});

	it("start_thread starts on the same computer with a local model, never a cloud one", async () => {
		const f = fixture({ onComputer: true });
		const result = await run(f.tools, "start_thread", {
			title: "Add health check",
			brief: "Add /health.",
		});
		expect(result).toMatch(/Started/);
		const [, scope, input] = f.send.mock.calls[0] as unknown as [
			unknown,
			Record<string, unknown>,
			Record<string, unknown>,
		];
		expect(scope.createNew).toBe(true);
		expect(scope.harnessId).toBe("api");
		expect(input.modelId).toBe(LOCAL);
		expect(String(input.modelId).startsWith("local/")).toBe(true);
	});

	it("start_thread can pick another model the computer offers, and refuses a cloud one", async () => {
		const f = fixture({ onComputer: true });
		const other = choices.models[1];
		if (other) {
			await run(f.tools, "start_thread", {
				title: "T",
				brief: "B",
				model: other.id,
			});
			const [, , input] = f.send.mock.calls[0] as unknown as [
				unknown,
				unknown,
				Record<string, unknown>,
			];
			expect(input.modelId).toBe(other.id);
		}
		const refused = await run(f.tools, "start_thread", {
			title: "T2",
			brief: "B2",
			model: "gpt-6-sol",
		});
		expect(refused).toMatch(/^Not started/);
		expect(f.send).toHaveBeenCalledTimes(other ? 1 : 0);
	});

	it("start_thread with no model named starts on the computer's first model when Y² itself has no local one", async () => {
		const send = vi.fn(async () => ({ turnStatus: "running", sessionId: "n" }));
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "gpt-6-sol",
			harnessId: "codex",
			onComputer: true,
			deps: {
				models: (async () => choices) as never,
				send: send as never,
				crew: () => null,
				placeOf: (async () => ({ place: "device", deviceId: "d1" })) as never,
			},
		});
		expect(
			await run(tools, "start_thread", { title: "T", brief: "B" }),
		).toMatch(/^Started/);
		expect(JSON.stringify(send.mock.calls[0])).toContain(LOCAL);
	});

	it("start_thread says why when the computer can run no model", async () => {
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: "gpt-6-sol",
			harnessId: "codex",
			onComputer: true,
			deps: {
				models: (async () =>
					computerThreadChoices({ providers: [], folders: [] }, true, {
						claudeCode: "signed-out",
					})) as never,
				placeOf: (async () => ({ place: "device", deviceId: "d1" })) as never,
			},
		});
		expect(
			await run(tools, "start_thread", { title: "T", brief: "B" }),
		).toMatch(/^Not started: .*Claude Code on this computer is signed out/);
	});

	it("message_thread reaches a thread on its own computer only", async () => {
		const f = fixture({ onComputer: true });
		expect(
			await run(f.tools, "message_thread", { id: "onhere", text: "go on" }),
		).toMatch(/Sent|Queued/);
		expect(f.send).toHaveBeenCalledTimes(1);
		// A cloud thread and another computer's thread are not this Super
		// agent's: it does not see them at all.
		for (const id of ["cloud", "other"])
			expect(await run(f.tools, "message_thread", { id, text: "go on" })).toBe(
				"No such thread in this project.",
			);
		expect(f.send).toHaveBeenCalledTimes(1);
	});

	it("lists and reads only the threads on its own computer", async () => {
		const f = fixture({ onComputer: true });
		const listed = await run(f.tools, "threads", {});
		expect(listed).toContain("onhere");
		expect(listed).not.toContain("Thread cloud");
		expect(listed).not.toContain("Thread other");
		for (const id of ["cloud", "other"])
			expect(await run(f.tools, "thread", { id })).toBe(
				"No such thread in this project.",
			);
	});

	it("has its own crew, keyed by its own chat (never the project's)", async () => {
		const f = fixture({ onComputer: true });
		await run(f.tools, "threads", {});
		expect(f.crewKeys.length).toBeGreaterThan(0);
		expect(new Set(f.crewKeys)).toEqual(new Set(["y2"]));
		const cloud = fixture({ onComputer: false });
		await run(cloud.tools, "threads", {});
		expect(new Set(cloud.crewKeys)).toEqual(new Set(["p"]));
	});

	it("retry_thread and set_thread_model refuse a cloud thread too", async () => {
		const f = fixture({ onComputer: true });
		const cloud = chat("cloud", {
			turnStatus: "failed",
			listedModelId: "gpt-6-sol",
		});
		const tools = ySquaredTools({
			userId: "u",
			projectId: "p",
			selfId: "y2",
			machines: {} as never,
			modelId: LOCAL,
			harnessId: "api",
			onComputer: true,
			deps: {
				metadata: (async () => cloud) as never,
				placeOf: async (_u: string, id: string) =>
					id === "y2"
						? { place: "device" as const, deviceId: "d1" }
						: { place: "cloud" as const },
				send: f.send as never,
				models: (async () => choices) as never,
				setModel: f.setModel as never,
			},
		});
		expect(await run(tools, "retry_thread", { id: "cloud" })).toMatch(
			/No such thread|cloud/,
		);
		expect(
			await run(tools, "set_thread_model", { id: "cloud", model: LOCAL }),
		).toMatch(/No such thread|cloud/);
		expect(f.send).not.toHaveBeenCalled();
		expect(f.setModel).not.toHaveBeenCalled();
	});

	it("list_models shows the computer's models and says where threads run", async () => {
		const f = fixture({ onComputer: true });
		const text = await run(f.tools, "list_models", {});
		expect(text).toContain(LOCAL);
		expect(text).toMatch(/this computer/i);
	});
});

describe("Y² in the cloud keeps its rule", () => {
	it("never takes a computer's Super agent for a thread to read or message", async () => {
		const f = fixture({ onComputer: false });
		expect(
			await run(f.tools, "message_thread", { id: "cloud-y2", text: "hi" }),
		).toMatch(/No such thread|not a thread/i);
		expect(f.send).not.toHaveBeenCalled();
	});

	it("a local thread stays title and state only, and it may message a cloud thread", async () => {
		const f = fixture({ onComputer: false });
		await run(f.tools, "thread", { id: "onhere" });
		expect(f.outcome).not.toHaveBeenCalled();
		expect(
			await run(f.tools, "message_thread", { id: "cloud", text: "go on" }),
		).toMatch(/Sent|Queued/);
	});
});
