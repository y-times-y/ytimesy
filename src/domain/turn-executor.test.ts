import { describe, expect, it } from "vitest";
import { TURN_BOX_HANDOFF_HISTORY_BYTES } from "./turn-box-protocol";
import {
	boxTurnBlock,
	boxTurnUsers,
	chooseTurnExecutor,
	historyFitsBox,
	localTurnExecutor,
	localTurnsEnabled,
} from "./turn-executor";

describe("chooseTurnExecutor", () => {
	const base = {
		configured: "durable-object" as const,
		userId: "alice",
		boxUsers: boxTurnUsers("alice, bob"),
		eligible: true,
		boxAlive: true,
	};

	it("sends an enabled user's API turn to a box that was seen lately", () => {
		expect(chooseTurnExecutor(base)).toBe("node");
		expect(chooseTurnExecutor({ ...base, boxUsers: boxTurnUsers("*") })).toBe(
			"node",
		);
	});

	it("never picks a Durable Object for an eligible turn (a Claude Code turn is one) while a box has room", () => {
		for (const userId of ["alice", "bob"])
			expect(chooseTurnExecutor({ ...base, userId })).toBe("node");
	});

	it("keeps the turn in its chat's Durable Object otherwise", () => {
		// No box seen lately: a down fleet never strands a turn.
		expect(chooseTurnExecutor({ ...base, boxAlive: false })).toBe(
			"durable-object",
		);
		// Not enabled, or a turn a box cannot run.
		expect(chooseTurnExecutor({ ...base, userId: "mallory" })).toBe(
			"durable-object",
		);
		expect(chooseTurnExecutor({ ...base, eligible: false })).toBe(
			"durable-object",
		);
		expect(
			chooseTurnExecutor({ ...base, boxUsers: boxTurnUsers(undefined) }),
		).toBe("durable-object");
	});

	it("never changes a deployment that runs turns on the node executor", () => {
		expect(chooseTurnExecutor({ ...base, configured: "node" })).toBe("node");
	});
});

it("runs turns locally only on a development server that asked for it", () => {
	const development = {
		YTIMESY_ENVIRONMENT: "development",
		NODE_ENV: "development",
	};
	expect(localTurnsEnabled({ ...development, YTIMESY_LOCAL_TURNS: "1" })).toBe(
		true,
	);
	expect(localTurnsEnabled(development)).toBe(false);
	expect(
		localTurnsEnabled({ ...development, YTIMESY_LOCAL_TURNS: "true" }),
	).toBe(false);
	// Production, or a deployment that forgot its environment, never does.
	expect(
		localTurnsEnabled({
			...development,
			NODE_ENV: "production",
			YTIMESY_LOCAL_TURNS: "1",
		}),
	).toBe(false);
	expect(localTurnsEnabled({ YTIMESY_LOCAL_TURNS: "1" })).toBe(false);
});

describe("boxTurnBlock (what keeps a turn off the boxes)", () => {
	const none = { subagent: false, evaluation: false };
	it("lets a plain root chat's turn run on a box", () => {
		expect(boxTurnBlock(none)).toBeNull();
	});
	it("keeps helper chats and evaluation runs in their Durable Objects", () => {
		expect(boxTurnBlock({ ...none, subagent: true })).toBe("subagent");
		expect(boxTurnBlock({ ...none, evaluation: true })).toBe("evaluation");
	});
	it("keeps lead mode fusion off the boxes", () => {
		expect(boxTurnBlock({ ...none, leadFusion: true })).toBe("lead-fusion");
	});
	it("never starts a turn on a box when its chat's machine is on EC2", () => {
		expect(boxTurnBlock({ ...none, ec2Machine: true })).toBe("ec2-machine");
		// Y² has no machine, whatever its row says.
		expect(
			boxTurnBlock({ ...none, ec2Machine: true, ySquared: true }),
		).toBeNull();
	});
	it("lets a Y² chat run on a box", () => {
		// Y² runs on a box: its tools go through the edge.
		expect(boxTurnBlock({ ...none, ySquared: true })).toBeNull();
	});
	it("no longer reads runtime secrets or a fresh machine: the edge writes the secrets file and the VM redacts", () => {
		// Facts that used to block are not part of the decision any more.
		expect(
			boxTurnBlock({
				...none,
				hasRuntimeSecrets: true,
				freshMachine: true,
			} as never),
		).toBeNull();
	});
});

describe("historyFitsBox", () => {
	it("queues a chat whose counted history passes the hand-off size for its object, never for a box", () => {
		expect(historyFitsBox(TURN_BOX_HANDOFF_HISTORY_BYTES + 1)).toBe(false);
		expect(historyFitsBox(8_350_000 * 1.0)).toBe(true);
		expect(historyFitsBox(9 * 1024 * 1024)).toBe(false);
	});

	it("never keeps a Claude Code turn off a box for its history's size", () => {
		// The owner's Super agent chat: 13 MB, over the 8 MB limit.
		expect(historyFitsBox(13 * 1024 * 1024)).toBe(false);
		expect(historyFitsBox(13 * 1024 * 1024, true)).toBe(true);
	});

	it("keeps the box for a chat of the allowed size, or one whose size is not known", () => {
		expect(historyFitsBox(TURN_BOX_HANDOFF_HISTORY_BYTES)).toBe(true);
		expect(historyFitsBox(0)).toBe(true);
		expect(historyFitsBox(undefined)).toBe(true);
	});
});

describe("localTurnExecutor", () => {
	const cloud = { executionPlace: "cloud", deviceId: null } as const;
	const device = { executionPlace: "device", deviceId: "d1" } as const;
	it("runs a local model's turn only on the computer its chat is on", () => {
		expect(localTurnExecutor({ local: true, place: device })).toEqual({
			executor: "device",
			deviceId: "d1",
		});
	});
	it("refuses a local model in a cloud chat, never queueing it for an object", () => {
		expect(() => localTurnExecutor({ local: true, place: cloud })).toThrow(
			/run only in chats on that computer/,
		);
	});
	it("refuses a cloud model in a chat on a computer", () => {
		expect(() => localTurnExecutor({ local: false, place: device })).toThrow(
			/pick a model from This computer/,
		);
	});
	it("refuses a chat whose computer was removed", () => {
		expect(() =>
			localTurnExecutor({
				local: true,
				place: { executionPlace: "device", deviceId: null },
			}),
		).toThrow(/was removed/);
	});
	it("leaves a cloud model in a cloud chat to the usual choice", () => {
		expect(localTurnExecutor({ local: false, place: cloud })).toBeNull();
	});
});
