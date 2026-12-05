import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiTurn } from "./api-turns";

/**
 * Local-first phase 3 (docs/design/local-first-chats.md, 3.4): the edge's
 * database side for a turn whose chat keeps its content on its computer. Its
 * checkpoint, progress and finalize write state only, its content ports are
 * not served, and a turn of an account chat still goes the old way.
 */
const calls = vi.hoisted(() => [] as string[]);
vi.mock("./content-free-turns", () => ({
	touchContentFreeTurn: async () => {
		calls.push("touch");
	},
	finalizeContentFreeTurn: async (_turn: unknown, state: string) => {
		calls.push(`finalize-free:${state}`);
		return state;
	},
}));
vi.mock("./api-turns", async (original) => ({
	...(await original<typeof import("./api-turns")>()),
	checkpointApiTurn: async () => {
		calls.push("checkpoint-content");
	},
	publishApiTurnProgress: async () => {
		calls.push("progress-content");
		return 0;
	},
	finalizeApiTurn: async () => {
		calls.push("finalize-content");
		return "completed";
	},
}));
vi.mock("./turn-box-port-handlers", () => ({
	turnBoxPort: async (_turn: unknown, op: string) => {
		calls.push(`port:${op}`);
		return { served: true, result: 1 };
	},
}));

const { createTurnBoxEdgeOps, DEVICE_CONTENT_PORTS } = await import(
	"./turn-box-edge"
);
const { DEVICE_DISCARDED_PORTS } = await import(
	"#/domain/device-content-ports"
);

const turn = (home: "account" | "device") =>
	({
		id: "t",
		lease_id: "l",
		session_id: "s",
		user_id: "u",
		executor: "device",
		content_home: home,
		items_from: "m1",
	}) as unknown as ApiTurn;
const input = {
	messages: [{ role: "user", content: "SECRET" }],
	items: [{ kind: "userMessage", id: "m1", text: "SECRET" }],
	state: "completed" as const,
};
const ops = () => createTurnBoxEdgeOps((run) => run());

beforeEach(() => {
	calls.length = 0;
});

describe("a turn of a chat whose content stays on its computer", () => {
	it("checkpoints and progress touch the lease and write no content", async () => {
		const edge = ops();
		await edge.checkpoint(turn("device"), input as never);
		await edge.progress(turn("device"), input.items as never);
		expect(calls).toEqual(["touch", "touch"]);
	});

	it("finalize writes the state only, and never the items, messages or a report", async () => {
		const edge = ops();
		const state = await edge.finalize(turn("device"), {
			...input,
			report: { summary: "SECRET", eventType: "completed" },
		} as never);
		expect(state).toBe("completed");
		expect(calls).toEqual(["finalize-free:completed"]);
	});

	it("tells the crew and the hub the state only: no items, so no last reply, request or canvas", async () => {
		const noted: { status: string; items: unknown[] }[] = [];
		const edge = createTurnBoxEdgeOps((run) => run(), {
			noteChat: async (_turn, status, items) => {
				noted.push({ status, items: [...items] });
			},
		});
		await edge.finalize(turn("device"), input as never);
		expect(noted).toEqual([{ status: "completed", items: [] }]);
	});

	it("does not serve the ports that would store content, and answers memory off", async () => {
		const edge = ops();
		for (const op of DEVICE_CONTENT_PORTS) {
			if (op === "memory") continue;
			expect(await edge.port(turn("device"), op, {} as never)).toEqual(
				op === "peerInboxRead"
					? { served: true, result: [] }
					: DEVICE_DISCARDED_PORTS.has(op)
						? { served: true, result: null }
						: { served: false },
			);
		}
		expect(
			await edge.port(turn("device"), "memory", { op: "init" } as never),
		).toEqual({ served: true, result: null });
		expect(
			await edge.port(turn("device"), "memory", { op: "parts" } as never),
		).toEqual({ served: false });
		expect(calls).toEqual([]);
	});

	it("answers the canvas revision read with nothing, so the canvas tool works in such a chat (it numbers from the computer's own items; a 501 made every canvas call fail with TurnPortUnavailable)", async () => {
		const edge = ops();
		expect(
			await edge.port(turn("device"), "canvasRevision", {
				title: "Plan",
			} as never),
		).toEqual({ served: true, result: null });
		expect(calls).toEqual([]);
	});

	it("still serves the content-free ports (models, placement, secrets)", async () => {
		const edge = ops();
		for (const op of ["devicePlacement", "deviceModels", "analytics"] as const)
			await edge.port(turn("device"), op, {} as never);
		expect(calls).toEqual([
			"port:devicePlacement",
			"port:deviceModels",
			"port:analytics",
		]);
	});
});

describe("a turn of a chat stored in the account", () => {
	it("goes the old way: content writes and content ports", async () => {
		const edge = ops();
		await edge.checkpoint(turn("account"), input as never);
		await edge.progress(turn("account"), input.items as never);
		await edge.port(turn("account"), "cloudProjectReport", {} as never);
		expect(calls).toEqual([
			"checkpoint-content",
			"progress-content",
			"port:cloudProjectReport",
		]);
	});
});
