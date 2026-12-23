import { describe, expect, it, vi } from "vitest";
import { MOVE_TO_CLOUD_TOOL } from "#/domain/move-to-cloud";
import { chatMoveTools, moveToCloudTools } from "./move-to-cloud-tool";

const call = async (
	tools: ReturnType<typeof moveToCloudTools>,
	input: unknown,
) =>
	(
		tools[MOVE_TO_CLOUD_TOOL] as unknown as {
			execute: (input: unknown) => Promise<Record<string, unknown>>;
		}
	).execute(input);

describe("which chats get move_to_cloud", () => {
	const ports = { plan: vi.fn(), move: vi.fn() };
	it("is a person's own chat on a computer, never a helper's, and none without a computer to move from", () => {
		expect(
			Object.keys(chatMoveTools({ rootChat: true, turnId: "t1", ports })),
		).toEqual([MOVE_TO_CLOUD_TOOL]);
		expect(chatMoveTools({ rootChat: false, turnId: "t1", ports })).toEqual({});
		expect(
			chatMoveTools({ rootChat: true, turnId: "t1", ports: undefined }),
		).toEqual({});
	});
});

describe("move_to_cloud tool", () => {
	it("plans with the turn id and tells the agent to ask the user", async () => {
		const plan = vi.fn(async () => ({
			planId: "p1",
			branch: "ytimesy/abcd1234",
			repository: { kind: "project" as const, name: "o/r" },
			send: [],
			skipped: [],
			secrets: ["TOKEN"],
			secretsRefused: [],
			historyItems: 4,
		}));
		const tools = moveToCloudTools({
			turnId: "t1",
			ports: { plan, move: vi.fn() },
		});
		const result = await call(tools, { action: "plan" });
		expect(plan).toHaveBeenCalledWith("t1");
		expect(result).toMatchObject({
			ok: true,
			planId: "p1",
			secrets: ["TOKEN"],
		});
		expect(String(result.note)).toMatch(/ask/i);
	});

	it("tells the agent to put the keys line in the plan when messages hold what look like keys, and only then", async () => {
		const view = {
			planId: "p1",
			branch: "ytimesy/abcd1234",
			repository: { kind: "project" as const, name: "o/r" },
			send: [],
			skipped: [],
			secrets: [],
			secretsRefused: [],
			historyItems: 4,
		};
		const withKeys = moveToCloudTools({
			turnId: "t1",
			ports: {
				plan: vi.fn(async () => ({ ...view, messagesHaveKeys: true })),
				move: vi.fn(),
			},
		});
		expect(String((await call(withKeys, { action: "plan" })).note)).toContain(
			"Messages contain what look like keys; they move with the history.",
		);
		const without = moveToCloudTools({
			turnId: "t1",
			ports: { plan: vi.fn(async () => view), move: vi.fn() },
		});
		expect(
			String((await call(without, { action: "plan" })).note),
		).not.toContain("look like keys");
	});

	it("moves with the request and the turn id", async () => {
		const move = vi.fn(async () => ({
			moved: true as const,
			branch: "ytimesy/abcd1234",
			historyItems: 4,
			files: 1,
			secrets: 1,
		}));
		const tools = moveToCloudTools({
			turnId: "t2",
			ports: { plan: vi.fn(), move },
		});
		const result = await call(tools, {
			action: "move",
			planId: "p1",
			secrets: ["TOKEN"],
		});
		expect(move).toHaveBeenCalledWith({
			planId: "p1",
			secrets: ["TOKEN"],
			turnId: "t2",
		});
		expect(result).toMatchObject({ ok: true, moved: true });
	});

	it("reports a refusal as an error the agent can act on, never throws", async () => {
		const tools = moveToCloudTools({
			turnId: "t2",
			ports: {
				plan: vi.fn(),
				move: vi.fn(async () => {
					throw new Error("The user has not answered yet.");
				}),
			},
		});
		expect(await call(tools, { action: "move", planId: "p1" })).toEqual({
			ok: false,
			error: "The user has not answered yet.",
		});
	});

	it("needs a plan id to move", async () => {
		const tools = moveToCloudTools({
			turnId: "t2",
			ports: { plan: vi.fn(), move: vi.fn() },
		});
		expect(await call(tools, { action: "move" })).toMatchObject({ ok: false });
	});
});
