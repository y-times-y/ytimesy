import { Effect } from "effect";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AgentTaskEvent } from "#/server/adapters/agent-task-events";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import {
	deliverAgentTaskEvents,
	deliverParentTaskNotification,
	REPORT_HELD_FOR_TURN,
	subagentReportMessage,
} from "./agent-task-event-delivery";

const mocks = vi.hoisted(() => ({
	accepted: vi.fn(),
	stage: vi.fn(),
	remove: vi.fn(),
	ack: vi.fn(),
	send: vi.fn(),
	claim: vi.fn(),
	claimWaiting: vi.fn(),
	defer: vi.fn(),
	delivered: vi.fn(),
	session: vi.fn(),
}));
vi.mock("#/server/adapters/agent-task-events", () => ({
	claimAgentTaskEvent: mocks.claim,
	claimWaitingAgentTaskEvents: mocks.claimWaiting,
	deferAgentTaskEvent: mocks.defer,
	markAgentTaskEventDelivered: mocks.delivered,
}));
vi.mock("#/server/adapters/agent-sessions", () => ({
	agentSessionForOwner: mocks.session,
	agentSessionMetadataForOwner: mocks.session,
}));
vi.mock("../adapters/server-peer-inbox", () => ({
	serverPeerMessageAccepted: mocks.accepted,
	stageServerPeerMessage: mocks.stage,
	removePendingServerPeerMessage: mocks.remove,
	acknowledgeServerPeerMessage: mocks.ack,
}));
vi.mock("./harness-workspace-session", () => ({
	sendHarnessWorkspaceTask: mocks.send,
}));
vi.mock("./session-workspace-machines", () => ({
	machinesForAgentSession: (machines: unknown) => machines,
}));
beforeEach(() => {
	vi.clearAllMocks();
	mocks.accepted.mockResolvedValue(false);
	// The mailbox's own limit (agent_peer_inbox_message_check).
	mocks.stage.mockImplementation(async (_to, _id, message: string) => {
		if (message.length > 12_000)
			throw new Error("violates agent_peer_inbox_message_check");
	});
	mocks.claimWaiting.mockResolvedValue([]);
	mocks.defer.mockResolvedValue(true);
	mocks.send.mockReturnValue(
		Effect.succeed({
			connection: { status: "authenticated" },
			turnStatus: "running",
		}),
	);
});

const parent = {
	id: "parent",
	userId: "owner",
	projectId: "project",
	harness: "codex",
	listedModelId: "model",
	turnStatus: "running",
	parentSessionId: "main",
} as AgentSessionRecord;

it("holds a report to a chat whose turn runs: no mid-turn injection, no second turn", async () => {
	await expect(
		deliverParentTaskNotification(
			{} as never,
			{ ...parent, parentSessionId: null },
			"event-1",
			"Child finished",
		),
	).rejects.toThrow(REPORT_HELD_FOR_TURN);
	expect(mocks.stage).not.toHaveBeenCalled();
	expect(mocks.send).not.toHaveBeenCalled();
});
it("a held report deferred by its own delivery job is not an error: the turn's end releases it", async () => {
	const event = {
		id: "event-1",
		userId: "owner",
		parentSessionId: "main",
		childSessionId: "child",
		eventType: "completed",
		payload: { message: "Child finished" },
	} as unknown as AgentTaskEvent;
	mocks.claim.mockResolvedValueOnce(event);
	mocks.session.mockImplementation(async (_user: string, id: string) =>
		id === "main"
			? { ...parent, id: "main", parentSessionId: null }
			: { ...parent, id: "child", agentRole: "writer" },
	);
	await expect(deliverAgentTaskEvents({} as never, "event-1")).resolves.toBe(0);
	expect(mocks.defer).toHaveBeenCalledWith("event-1", REPORT_HELD_FOR_TURN);
	expect(mocks.delivered).not.toHaveBeenCalled();
	expect(mocks.send).not.toHaveBeenCalled();
});
it("injects notifications into an active subagent parent without launching a second turn", async () => {
	await expect(
		deliverParentTaskNotification(
			{} as never,
			parent,
			"event-1",
			"Child finished",
		),
	).rejects.toThrow("safe point");
	expect(mocks.stage).toHaveBeenCalledWith(
		"parent",
		"event-1",
		"Child finished",
	);
	expect(mocks.send).not.toHaveBeenCalled();
});
it("does not wake a leader again after safe-point acknowledgement", async () => {
	mocks.accepted.mockResolvedValue(true);
	await deliverParentTaskNotification(
		{} as never,
		{ ...parent, turnStatus: "completed" },
		"event-1",
		"Child finished",
	);
	expect(mocks.send).not.toHaveBeenCalled();
});
it("falls back to one idle wakeup when the active turn ended before consuming its mailbox", async () => {
	await deliverParentTaskNotification(
		{} as never,
		{ ...parent, turnStatus: "completed" },
		"event-1",
		"Child finished",
	);
	expect(mocks.remove).toHaveBeenCalledWith("parent", "event-1");
	expect(mocks.send).toHaveBeenCalledTimes(1);
	expect(mocks.ack).toHaveBeenCalledWith("parent", "event-1");
});
it("bounds long child summaries before staging them in the mailbox", async () => {
	await expect(
		deliverParentTaskNotification(
			{} as never,
			parent,
			"event-1",
			"x".repeat(16000),
		),
	).rejects.toThrow("safe point");
	expect(mocks.stage.mock.calls[0][2].length).toBeLessThan(12000);
	expect(mocks.stage.mock.calls[0][2]).toContain(
		"full report is in the subagent's card",
	);
});

function event(eventType: AgentTaskEvent["eventType"]): AgentTaskEvent {
	return {
		id: "event-1",
		userId: "user-1",
		parentSessionId: "parent-1",
		childSessionId: "child-1",
		eventType,
		payload: { message: "Evidence here" },
		attempts: 1,
	};
}

describe("subagent report messages", () => {
	it("passes the report through as a claim for the parent to verify", () => {
		const message = subagentReportMessage(event("completed"));
		expect(message).toContain("Evidence here");
		expect(message).toContain("Treat it as a claim");
		expect(message).toContain("give a full report");
		expect(subagentReportMessage(event("blocked"))).toContain("Evidence here");
	});
});

describe("reports waiting for one idle chat", () => {
	const reportFrom = (name: string): AgentTaskEvent => ({
		...event("completed"),
		id: `event-${name}`,
		parentSessionId: "main",
		childSessionId: `child-${name}`,
		payload: { message: `${name} finished` },
	});
	const sessions = (turnStatus: string, roles: Record<string, unknown> = {}) =>
		mocks.session.mockImplementation(async (_user: string, id: string) =>
			id === "main"
				? { ...parent, id, parentSessionId: null, turnStatus }
				: {
						...parent,
						id,
						agentRole: id in roles ? roles[id] : "writer",
					},
		);
	beforeEach(() => {
		mocks.claim
			.mockResolvedValueOnce(reportFrom("one"))
			.mockResolvedValue(null);
		mocks.claimWaiting.mockResolvedValue([
			reportFrom("two"),
			reportFrom("three"),
		]);
	});

	it("all reach it in one turn, not a turn each", async () => {
		sessions("completed");
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(3);
		expect(mocks.send).toHaveBeenCalledTimes(1);
		const sent = mocks.send.mock.calls[0]?.[2] as { runtimeText: string };
		for (const name of ["one", "two", "three"])
			expect(sent.runtimeText).toContain(`${name} finished`);
		// The note on how to treat a report is said once.
		expect(sent.runtimeText.split("Treat it as a claim")).toHaveLength(2);
		for (const name of ["one", "two", "three"]) {
			expect(mocks.ack).toHaveBeenCalledWith("main", `event-${name}`);
			expect(mocks.delivered).toHaveBeenCalledWith(`event-${name}`);
		}
	});

	it("a long report is cut on its own, and the others stay whole", async () => {
		sessions("completed");
		mocks.claim.mockReset();
		mocks.claim
			.mockResolvedValueOnce({
				...reportFrom("one"),
				payload: { message: "x".repeat(16_000) },
			})
			.mockResolvedValue(null);
		await deliverAgentTaskEvents({} as never);
		const sent = mocks.send.mock.calls[0]?.[2] as { runtimeText: string };
		expect(sent.runtimeText).toContain("Report excerpt truncated");
		expect(sent.runtimeText).toContain("three finished");
	});

	it("long ones wake it once: noting them as read never sends them again", async () => {
		sessions("completed");
		const long = (name: string) => ({
			...reportFrom(name),
			payload: { message: name.repeat(3_000) },
		});
		mocks.claim.mockReset();
		mocks.claim.mockResolvedValueOnce(long("one")).mockResolvedValue(null);
		mocks.claimWaiting.mockResolvedValue([long("two"), long("four")]);
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(3);
		expect(mocks.send).toHaveBeenCalledTimes(1);
		expect(mocks.defer).not.toHaveBeenCalled();
		for (const name of ["one", "two", "four"])
			expect(mocks.delivered).toHaveBeenCalledWith(`event-${name}`);
	});

	it("a mailbox that fails after the wake does not send them again", async () => {
		sessions("completed");
		mocks.stage.mockRejectedValue(new Error("connection lost"));
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(3);
		expect(mocks.send).toHaveBeenCalledTimes(1);
		expect(mocks.defer).not.toHaveBeenCalled();
	});

	it("claims no other report while the chat's turn runs", async () => {
		sessions("running");
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(0);
		expect(mocks.claimWaiting).not.toHaveBeenCalled();
	});

	it("puts every report back when the turn could not start", async () => {
		sessions("completed");
		mocks.send.mockReturnValue(
			Effect.succeed({
				connection: { status: "authenticated" },
				turnStatus: "failed",
			}),
		);
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(0);
		for (const name of ["one", "two", "three"])
			expect(mocks.defer).toHaveBeenCalledWith(
				`event-${name}`,
				"The parent wakeup turn failed.",
			);
		expect(mocks.delivered).not.toHaveBeenCalled();
	});

	it("leaves out one already read, and one that is no helper's report", async () => {
		sessions("completed", { "child-three": null });
		mocks.accepted.mockImplementation(
			async (_chat: string, id: string) => id === "event-two",
		);
		await expect(deliverAgentTaskEvents({} as never)).resolves.toBe(3);
		const sent = mocks.send.mock.calls[0]?.[2] as { runtimeText: string };
		expect(sent.runtimeText).not.toContain("two finished");
		expect(sent.runtimeText).not.toContain("three finished");
	});
});

describe("a report a waiter takes while it is being delivered", () => {
	const event = {
		id: "event-1",
		userId: "owner",
		parentSessionId: "parent",
		childSessionId: "child",
		type: "completed",
		payload: { message: "done" },
		attempts: 1,
	} as unknown as AgentTaskEvent;
	beforeEach(() => {
		mocks.claim.mockResolvedValueOnce(event).mockResolvedValue(null);
		mocks.session.mockImplementation(async (_user: string, id: string) =>
			id === "parent"
				? parent
				: { ...parent, id: "child", agentRole: "checker" },
		);
	});

	it("retracts the staged copy instead of putting the taken event back", async () => {
		mocks.defer.mockResolvedValue(false);
		await deliverAgentTaskEvents({} as never, "event-1");
		expect(mocks.stage).toHaveBeenCalledWith(
			"parent",
			"event-1",
			expect.any(String),
		);
		expect(mocks.remove).toHaveBeenCalledWith("parent", "event-1");
	});

	it("still defers an untaken event for the parent's next safe point", async () => {
		mocks.defer.mockResolvedValue(true);
		await expect(
			deliverAgentTaskEvents({} as never, "event-1"),
		).rejects.toThrow("safe point");
		expect(mocks.remove).not.toHaveBeenCalled();
	});
});
