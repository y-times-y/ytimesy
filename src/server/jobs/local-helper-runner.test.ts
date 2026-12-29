import { describe, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import type { ThreadModel } from "#/domain/y-squared-models";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { subagentTools } from "../services/subagent-tools";
import { deviceSubagentToolDeps } from "./device-subagent-deps";
import { createLocalHelpers } from "./local-helper-runner";
import { type LocalHelperRecord, memoryHelperStorage } from "./local-helpers";
import type { LocalSendRequest } from "./local-send";
import { TurnBoxTurnSession } from "./turn-box-client";
import { boxSubagentToolDeps } from "./turn-box-ports";

const identity = (sessionId: string, turnId: string) => ({
	id: turnId,
	session_id: sessionId,
	user_id: "u1",
	connection_id: null,
	connection_revision: localRevision("codex"),
	model_id: "gpt-test",
	lease_id: "lease",
	settings: {},
	failover: null,
	run_attempts: 0,
});

const sessionPorts = (sessionId: string) => async (op: string) => {
	if (op === "sessionMetadata")
		return { id: sessionId, listedModelId: null, parentSessionId: null };
	if (op === "deviceModels") return { models: HERE };
	if (op === "devicePlacement") return { folder: null };
	return null;
};

/** A standalone session whose own ports answer nothing: everything helper-related is the store's. */
const sessionFor = (sessionId: string, turnId: string) =>
	TurnBoxTurnSession.standalone(identity(sessionId, turnId), {
		ports: sessionPorts(sessionId),
	});

/** This computer's models: two plans, each with its own reasoning levels. */
const HERE: ThreadModel[] = [
	["codex", "gpt-test", ["low", "high"]],
	["codex", "gpt-quick", ["low", "medium"]],
	["claude-code", "claude-strong", ["high", "max"]],
].map(([provider, model, reasoning]) => ({
	id: `local/${provider}/${model}`,
	label: model as string,
	harness: "api",
	route: "This computer",
	tier: null,
	reasoning: reasoning as string[],
	defaultReasoning: (reasoning as string[])[0],
	speeds: [],
	usable: true,
	billing: "plan",
}));

function setup(
	submit: (request: LocalSendRequest, call: number) => unknown = () => ({
		started: true,
	}),
	/** Holds a helper's turn open until its Stop, as a running turn is. */
	runsUntilStopped: (run: number) => boolean = () => false,
) {
	const storage = memoryHelperStorage();
	const ran: TurnBoxTurnSession[] = [];
	const submitted: LocalSendRequest[] = [];
	const stopped: string[] = [];
	let link: ReturnType<typeof createLocalHelpers>;
	link = createLocalHelpers({
		retryMs: 5,
		userId: "u1",
		storage,
		models: () => HERE,
		items: () => [],
		messages: () => [],
		facts: () => ({ folder: "/work/app", projectId: "p1", title: null }),
		run: async (session) => {
			ran.push(session);
			// What runDeviceTurn does around the turn.
			await link.attach(session);
			if (runsUntilStopped(ran.length))
				await vi.waitFor(() => expect(session.wasStopped()).toBe(true));
			session.reportAtFinalize = {
				summary:
					storage.get(session.turn.session_id)?.title === "Beta"
						? "BETA-OK"
						: "There are 2 entries.",
				eventType: "completed",
			};
			link.detach(session);
		},
		submitLead: async (request) => {
			submitted.push(request);
			return submit(request, submitted.length);
		},
		stopChat: (chatId) => {
			stopped.push(chatId);
			ran
				.filter((run) => run.turn.session_id === chatId)
				.at(-1)
				?.cancelNow();
			return true;
		},
	});
	return { link, storage, ran, submitted, stopped };
}

describe("the helper link of a local turn", () => {
	it("serves the helper ops to a turn that stays on this computer and runs the helper as its own chat", async () => {
		const s = setup();
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		expect(lead.hasLocalHelpers()).toBe(true);
		// The tools' own calls, over the session's port.
		const [leadRecord] = (await lead.port("subagent", {
			dep: "tree",
			args: ["u1", "lead-1"],
		} as never)) as { id: string; listedModelId: string }[];
		expect(leadRecord).toMatchObject({
			id: "lead-1",
			listedModelId: "local/codex/gpt-test",
		});
		const child = (await lead.port("subagent", {
			dep: "openTask",
			args: [
				{
					userId: "u1",
					projectId: "p1",
					parentSessionId: "lead-1",
					title: "Count",
					harness: "api",
					modelId: "local/codex/gpt-test",
					prompt: "count the entries",
					placement: "shared",
					access: "read_only",
				},
			],
		} as never)) as { id: string };
		await lead.port("subagent", {
			dep: "saveSpec",
			args: [
				"u1",
				child.id,
				{ role: "researcher", budget: { steps: 40, minutes: 20, tokens: 100 } },
			],
		} as never);
		await lead.port("subagent", {
			dep: "start",
			args: [{ userId: "u1", sessionId: "lead-1" }, child.id],
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 20));
		// The helper's turn ran as a standalone turn of its own chat, seeded with its brief.
		expect(s.ran).toHaveLength(1);
		const helperSession = s.ran[0] as TurnBoxTurnSession;
		expect(helperSession.turn.session_id).toBe(child.id);
		expect(helperSession.isStandalone).toBe(true);
		expect(helperSession.turn.model_id).toBe("gpt-test");
		// Its end filed the report with the lead (its turn ended before: it wakes).
		await new Promise((resolve) => setTimeout(resolve, 20));
		s.link.detach(lead);
		expect(s.submitted).toHaveLength(1);
		expect(s.submitted[0]).toMatchObject({
			chatId: "lead-1",
			modelId: "local/codex/gpt-test",
		});
		expect(s.submitted[0]?.text).toContain("There are 2 entries.");
		expect(s.storage.get(child.id)?.taskState).toBe("done");
	});

	it("gives nothing to a turn that is not on a local route", async () => {
		const s = setup();
		const other = TurnBoxTurnSession.standalone(
			{ ...identity("c", "t"), connection_revision: "cloud-rev" },
			{ ports: async () => null },
		);
		await s.link.attach(other);
		expect(other.hasLocalHelpers()).toBe(false);
	});

	it("stops a lead's helpers when its turn was stopped, whoever stopped it", async () => {
		const s = setup();
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		const child = (await lead.port("subagent", {
			dep: "openTask",
			args: [
				{
					userId: "u1",
					projectId: "p1",
					parentSessionId: "lead-1",
					title: "Count",
					harness: "api",
					modelId: "local/codex/gpt-test",
					prompt: "x",
				},
			],
		} as never)) as { id: string };
		// A helper that has started and is running.
		s.storage.put({
			...(s.storage.get(child.id) as LocalHelperRecord),
			turnStatus: "running",
		});
		lead.cancelNow();
		s.link.detach(lead);
		expect(s.submitted).toEqual([]);
		void child;
	});

	async function twoHelpers(s: ReturnType<typeof setup>) {
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		const ids: string[] = [];
		for (const title of ["Alpha", "Beta"]) {
			const child = (await lead.port("subagent", {
				dep: "openTask",
				args: [
					{
						userId: "u1",
						projectId: "p1",
						parentSessionId: "lead-1",
						title,
						harness: "api",
						modelId: "local/codex/gpt-test",
						prompt: "x",
						placement: "shared",
						access: "read_only",
					},
				],
			} as never)) as { id: string };
			await lead.port("subagent", {
				dep: "saveSpec",
				args: [
					"u1",
					child.id,
					{
						role: "researcher",
						budget: { steps: 40, minutes: 20, tokens: 100 },
					},
				],
			} as never);
			ids.push(child.id);
		}
		return { lead, ids };
	}

	it("starts a running helper's next turn with the message that interrupted it", async () => {
		const s = setup(undefined, (run) => run === 1);
		const { lead, ids } = await twoHelpers(s);
		const [helper] = ids as [string];
		await lead.port("subagent", {
			dep: "start",
			args: [{ userId: "u1", sessionId: "lead-1" }, helper],
		} as never);
		await vi.waitFor(() => expect(s.ran).toHaveLength(1));
		await new Promise((resolve) => setTimeout(resolve, 10));
		await lead.port("subagent", {
			dep: "interrupt",
			args: [null, "lead-1", helper, "count the lines instead"],
		} as never);
		await vi.waitFor(() => expect(s.stopped).toEqual([helper]));
		await vi.waitFor(() => expect(s.ran).toHaveLength(2));
		expect(JSON.stringify(await s.ran[1]?.history())).toContain(
			"count the lines instead",
		);
		s.link.close();
	});

	it("delivers both reports of two helpers that end together while the lead is at rest, though the first wake is declined", async () => {
		// The lead's own turn is over; the app's send first declines (its queue is
		// still closing the lead's last turn), then takes the next.
		const s = setup((_request, call) =>
			call === 1 ? { started: false, reason: "off" } : { started: true },
		);
		const { lead, ids } = await twoHelpers(s);
		s.link.detach(lead);
		for (const id of ids)
			await lead.port("subagent", {
				dep: "start",
				args: [{ userId: "u1", sessionId: "lead-1" }, id],
			} as never);
		await vi.waitFor(() => {
			const taken = s.submitted.filter((_, index) => index > 0);
			expect(taken.map((request) => request.text).join("\n")).toContain(
				"There are 2 entries.",
			);
			expect(taken.map((request) => request.text).join("\n")).toContain(
				"BETA-OK",
			);
		});
		s.link.close();
	});

	it("keeps a report stored from the moment it is filed until the lead's turn started with it", async () => {
		const s = setup(() => ({ started: false, reason: "off" }));
		const { lead, ids } = await twoHelpers(s);
		s.link.detach(lead);
		await lead.port("subagent", {
			dep: "start",
			args: [{ userId: "u1", sessionId: "lead-1" }, ids[0]],
		} as never);
		await new Promise((resolve) => setTimeout(resolve, 30));
		// Never taken: still stored, and a relaunch's recovery offers it again.
		expect(s.storage.get(ids[0] as string)?.pendingReport?.summary).toBe(
			"There are 2 entries.",
		);
		s.link.close();
	});

	it("wakes the lead again for a report filed milliseconds after a wake started, when that wake turn ends", async () => {
		const s = setup();
		const first = await twoHelpers(s);
		s.link.detach(first.lead);
		const [alpha, beta] = first.ids as [string, string];
		const start = (id: string) =>
			first.lead.port("subagent", {
				dep: "start",
				args: [{ userId: "u1", sessionId: "lead-1" }, id],
			} as never);
		// Helpers end by hand, like the app does: Alpha first, Beta 12 ms later.
		const wakeTurn = sessionFor("lead-1", "turn-wake");
		const host = s.link as unknown as { attach: typeof s.link.attach };
		s.submitted.length = 0;
		// Alpha's start; its run files the report and wakes the lead.
		await start(alpha);
		await vi.waitFor(() => expect(s.submitted).toHaveLength(1));
		// The wake turn begins (attach), Beta ends meanwhile, then the wake turn ends.
		await host.attach(wakeTurn);
		await start(beta);
		await new Promise((resolve) => setTimeout(resolve, 12));
		s.link.detach(wakeTurn);
		await vi.waitFor(() => expect(s.submitted).toHaveLength(2));
		expect(s.submitted[1]?.text).toContain("BETA-OK");
		s.link.close();
	});
});

/** The agent tool as a turn of `session` has it, over the session's own ports. */
async function agentOf(session: TurnBoxTurnSession, reasoning?: string) {
	const call = <T>(op: string, args: unknown) =>
		session.port(op as never, args as never) as Promise<T>;
	const deps = deviceSubagentToolDeps({
		session,
		base: boxSubagentToolDeps(call as never),
		vm: () => undefined,
	});
	const id = session.turn.session_id;
	const parent = ((await deps.tree?.("u1", id)) ?? []).find(
		(entry) => entry.id === id,
	) as AgentSessionRecord;
	const tools = subagentTools({
		machines: {} as never,
		parent,
		workspace: async () => ({}) as never,
		signal: new AbortController().signal,
		modelChoice: true,
		...(reasoning ? { parentReasoning: reasoning } : {}),
		deps: {
			...deps,
			ancestors: (user, chat) =>
				call("subagent", { dep: "ancestors", args: [user, chat] }),
		},
	});
	return (input: object) =>
		(
			tools.agent as unknown as {
				execute: (input: object, options: object) => Promise<unknown>;
			}
		).execute(
			{ role: "researcher", title: "Look", brief: "look", ...input },
			{ toolCallId: "t", messages: [] },
		);
}

describe("helpers of a chat that stays on this computer choose their own helpers' models", () => {
	const ranOn = (session: TurnBoxTurnSession | undefined) => ({
		provider: session?.turn.connection_revision,
		model: session?.turn.model_id,
		settings: session?.turn.settings,
	});

	it("runs levels 1, 2 and 3 each on the model and level its parent chose", async () => {
		const s = setup();
		const lead = TurnBoxTurnSession.standalone(
			{
				...identity("lead-1", "turn-1"),
				settings: { reasoning: "high", speed: "fast" },
			},
			{ ports: sessionPorts("lead-1") },
		);
		await s.link.attach(lead);
		const chosen = [
			{ model: "local/claude-code/claude-strong", reasoning: "max" },
			{ model: "local/codex/gpt-quick", reasoning: "medium" },
			{ model: "local/codex/gpt-test", reasoning: "low" },
		];
		let parent = lead;
		for (const [index, choice] of chosen.entries()) {
			await (await agentOf(parent))(choice);
			await vi.waitFor(() => expect(s.ran).toHaveLength(index + 1));
			parent = s.ran[index] as TurnBoxTurnSession;
			// Its own helper asks while it works, over its own turn's ports.
			await s.link.attach(parent);
		}
		expect(s.ran.map(ranOn)).toEqual([
			{
				provider: localRevision("claude-code"),
				model: "claude-strong",
				settings: { reasoning: "max" },
			},
			{
				provider: localRevision("codex"),
				model: "gpt-quick",
				settings: { reasoning: "medium" },
			},
			{
				provider: localRevision("codex"),
				model: "gpt-test",
				settings: { reasoning: "low", speed: "fast" },
			},
		]);
		s.link.close();
	});

	it("keeps a helper's level when a message resumes it", async () => {
		const s = setup();
		const lead = sessionFor("lead-1", "turn-1");
		await s.link.attach(lead);
		await (await agentOf(lead))({
			model: "local/codex/gpt-quick",
			reasoning: "medium",
		});
		await vi.waitFor(() => expect(s.ran).toHaveLength(1));
		const helper = s.ran[0]?.turn.session_id as string;
		await lead.port("subagent", {
			dep: "message",
			args: ["lead-1", helper, "one more thing"],
		} as never);
		await vi.waitFor(() => expect(s.ran).toHaveLength(2));
		expect(ranOn(s.ran[1])).toEqual({
			provider: localRevision("codex"),
			model: "gpt-quick",
			settings: { reasoning: "medium" },
		});
		s.link.close();
	});
});
