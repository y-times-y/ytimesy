import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiTurn } from "./api-turns";

const mocks = vi.hoisted(() => ({
	owner: {
		id: "s1",
		userId: "u1",
		parentSessionId: null as string | null,
		providerRef: "vm-1",
	},
	order: [] as string[],
	commit: vi.fn(),
	finish: vi.fn(),
	report: vi.fn(),
	release: vi.fn(),
	enqueue: vi.fn(),
	queued: vi.fn(),
	saveResult: vi.fn(),
	pause: vi.fn(),
	otherTurn: vi.fn(),
}));
vi.mock("./agent-sessions", () => ({
	agentSessionMetadataForOwner: async () => mocks.owner,
}));
vi.mock("./agent-task-events", () => ({
	releaseHeldAgentTaskEvents: mocks.release,
	saveAgentTaskResultAndEvent: mocks.saveResult,
}));
vi.mock("./api-turns", () => ({
	replaceSettledTurnItem: vi.fn(),
	otherRunningTurnOnMachine: mocks.otherTurn,
}));
vi.mock("../services/thinking-pause", () => ({
	pauseVmAtWorkEnd: mocks.pause,
}));
vi.mock("./after-response", () => ({ startAfterResponse: () => false }));
vi.mock("../services/project-knowledge", () => ({
	recordCloudProjectReport: mocks.report,
}));
vi.mock("../services/turn-commit", () => ({ commitSessionTurn: mocks.commit }));
vi.mock("../jobs/api-turn", () => ({ finishPullRequestHandoff: mocks.finish }));
vi.mock("../jobs/queue", () => ({ enqueueAgentTaskEvent: mocks.enqueue }));
vi.mock("../services/queued-user-messages", () => ({
	startQueuedUserTurn: mocks.queued,
}));

import {
	afterBoxTurnSettled,
	afterDeviceTurnSettled,
} from "./turn-box-edge-work";

const turn = { id: "t1", user_id: "u1", session_id: "s1" } as ApiTurn;
const machines = { exec: vi.fn() } as never;

beforeEach(() => {
	for (const fn of [
		mocks.commit,
		mocks.finish,
		mocks.report,
		mocks.release,
		mocks.enqueue,
		mocks.queued,
		mocks.saveResult,
		mocks.pause,
		mocks.otherTurn,
	])
		fn.mockReset();
	mocks.owner.parentSessionId = null;
	mocks.release.mockResolvedValue(1);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("afterBoxTurnSettled (the edge's work after a box's turn settled)", () => {
	it("publishes what the edge committed, then reports, delivers held reports and starts the next queued message", async () => {
		const publish = vi.fn();
		mocks.commit.mockResolvedValue({ publish });
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: true },
			{ machines: () => machines },
		);
		expect(mocks.commit).toHaveBeenCalledOnce();
		expect(mocks.finish).toHaveBeenCalledWith(turn, publish, expect.anything());
		expect(mocks.report).toHaveBeenCalledOnce();
		expect(mocks.enqueue).toHaveBeenCalledOnce();
		expect(mocks.queued).toHaveBeenCalledWith(expect.anything(), "u1", "s1");
	});

	it("a stopped or failed turn starts the message waiting behind it, and wakes for held reports", async () => {
		for (const state of ["cancelled", "failed"] as const) {
			mocks.queued.mockClear();
			mocks.enqueue.mockClear();
			await afterBoxTurnSettled(
				turn,
				{ state, items: [], publish: false },
				{ machines: () => machines },
			);
			expect(mocks.queued).toHaveBeenCalledWith(expect.anything(), "u1", "s1");
			expect(mocks.enqueue).toHaveBeenCalledOnce();
			expect(mocks.commit).not.toHaveBeenCalled();
			expect(mocks.report).not.toHaveBeenCalled();
		}
	});

	it("a Stop that raced completion still hands off the commit, and saves no report", async () => {
		const publish = vi.fn();
		mocks.commit.mockResolvedValue({ publish });
		await afterBoxTurnSettled(
			turn,
			{ state: "cancelled", items: [], publish: true },
			{ machines: () => machines },
		);
		expect(mocks.finish).toHaveBeenCalledOnce();
		expect(mocks.report).not.toHaveBeenCalled();
		expect(mocks.queued).toHaveBeenCalledOnce();
	});

	it("does not commit or push when the box committed nothing to push", async () => {
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: false },
			{ machines: () => machines },
		);
		expect(mocks.commit).not.toHaveBeenCalled();
		expect(mocks.queued).toHaveBeenCalledOnce();
	});

	it("one failing step never stops the next (each is best effort, as at the end of runApiTurn)", async () => {
		mocks.commit.mockRejectedValue(new Error("GitHub is down"));
		mocks.report.mockRejectedValue(new Error("db"));
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: true },
			{ machines: () => machines },
		);
		expect(mocks.queued).toHaveBeenCalledOnce();
	});

	it("pauses the chat's machine last, through the turn-end pause's guards", async () => {
		mocks.queued.mockImplementation(async () => {
			mocks.order.push("queued");
			return false;
		});
		mocks.pause.mockImplementation(async (input) => {
			mocks.order.push("pause");
			await input.otherTurnOnMachine("vm-1");
			return "paused";
		});
		mocks.order.length = 0;
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: false },
			{ machines: () => machines },
		);
		expect(mocks.order).toEqual(["queued", "pause"]);
		expect(mocks.pause).toHaveBeenCalledWith(
			expect.objectContaining({
				vm: "vm-1",
				machines,
				nextTurnStarted: false,
				trigger: "turn_end",
			}),
		);
		expect(mocks.otherTurn).toHaveBeenCalledWith("u1", "t1", "vm-1");
	});

	it("tells the pause when the next queued message started a turn", async () => {
		mocks.queued.mockResolvedValue(true);
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: false },
			{ machines: () => machines },
		);
		expect(mocks.pause).toHaveBeenCalledWith(
			expect.objectContaining({ nextTurnStarted: true }),
		);
	});

	it("leaves a helper's machine to its own idle pause", async () => {
		mocks.owner.parentSessionId = "parent";
		await afterBoxTurnSettled(
			turn,
			{ state: "completed", items: [], publish: false },
			{ machines: () => machines },
		);
		expect(mocks.pause).not.toHaveBeenCalled();
	});
});

describe("afterDeviceTurnSettled (a local chat's turn, settled on the user's computer)", () => {
	it("files a helper's report for its lead and wakes it; nothing is pushed or reported to the project", async () => {
		mocks.owner.parentSessionId = "lead" as never;
		mocks.saveResult.mockResolvedValue("event-1");
		await afterDeviceTurnSettled(
			turn,
			{
				state: "completed",
				report: { summary: "Wrote parser.txt", eventType: "completed" },
			},
			{ machines: () => machines },
		);
		expect(mocks.saveResult).toHaveBeenCalledWith({
			sessionId: "s1",
			turnId: "t1",
			eventType: "completed",
			summary: "Wrote parser.txt",
		});
		expect(mocks.enqueue).toHaveBeenCalledWith("event-1");
		expect(mocks.release).not.toHaveBeenCalled();
		expect(mocks.commit).not.toHaveBeenCalled();
		expect(mocks.report).not.toHaveBeenCalled();
	});

	it("files no report for a turn that settled otherwise (a Stop raced its end)", async () => {
		mocks.owner.parentSessionId = "lead" as never;
		await afterDeviceTurnSettled(turn, {
			state: "cancelled",
			report: { summary: "Wrote parser.txt", eventType: "completed" },
		});
		expect(mocks.saveResult).not.toHaveBeenCalled();
	});

	it("a lead's turn releases its held helper reports and starts the next queued message", async () => {
		await afterDeviceTurnSettled(
			turn,
			{ state: "failed" },
			{ machines: () => machines },
		);
		expect(mocks.saveResult).not.toHaveBeenCalled();
		expect(mocks.release).toHaveBeenCalledWith("s1");
		expect(mocks.enqueue).toHaveBeenCalledOnce();
		expect(mocks.queued).toHaveBeenCalledWith(expect.anything(), "u1", "s1");
	});
});
