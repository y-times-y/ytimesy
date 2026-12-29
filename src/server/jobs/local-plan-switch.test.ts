import { describe, expect, it, vi } from "vitest";
import { localRevision } from "#/domain/local-route";
import type { SessionItem } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import { type LocalPlanSwitch, runWithPlanSwitch } from "./local-plan-switch";
import type { TurnBoxTurnSession } from "./turn-box-client";

const model = (id: string, over: Partial<ThreadModel> = {}): ThreadModel => ({
	id,
	label: id.split("/").at(-1) as string,
	harness: "api",
	route: "This computer",
	tier: "frontier",
	reasoning: ["low", "high"],
	defaultReasoning: "low",
	speeds: [],
	usable: true,
	billing: "plan",
	...over,
});
const items = [
	{ kind: "userMessage", id: "u", text: "go", sentBy: "person" },
] as unknown as SessionItem[];
const messages = [{ role: "user" as const, content: "go" }];

function turn(over: Partial<LocalPlanSwitch> = {}, alone = true) {
	const checkpoint = vi.fn(async (..._saved: unknown[]) => undefined);
	const session = {
		turn: {
			id: "t",
			session_id: "chat",
			model_id: "claude-opus-5-6",
			connection_revision: localRevision("claude-code"),
			settings: { reasoning: "high", speed: "fast", suggest: true },
		},
		isStandalone: alone,
		wasStopped: () => false,
		planSpent: null,
		checkpoint,
	} as unknown as TurnBoxTurnSession;
	const moved = vi.fn();
	const options: LocalPlanSwitch = {
		models: () => [
			model("local/claude-code/claude-opus-5-6"),
			model("local/codex/gpt"),
		],
		enabled: async () => true,
		moved,
		...over,
	};
	/** Spends whichever plan is named, and answers on any other. */
	const run = (spent: string[]) => {
		const ran: string[] = [];
		return {
			ran,
			outcome: runWithPlanSwitch(session, options, async (now) => {
				ran.push(now.turn.model_id);
				if (!spent.includes(now.turn.model_id)) return "completed" as const;
				await now.planSpent?.({ items, messages });
				return "failed" as const;
			}),
		};
	};
	return { session, checkpoint, moved, options, run };
}

describe("a Mac chat whose subscription ran out", () => {
	it("goes on in the same turn on the next one, and says so", async () => {
		const { session, checkpoint, moved, run } = turn();
		const { ran, outcome } = run(["claude-opus-5-6"]);
		expect(await outcome).toBe("completed");
		expect(ran).toEqual(["claude-opus-5-6", "gpt"]);
		expect(session.turn).toMatchObject({
			id: "t",
			model_id: "gpt",
			connection_revision: localRevision("codex"),
			settings: { reasoning: "high", suggest: true },
		});
		// Another plan may not have the speed.
		expect(session.turn.settings).not.toHaveProperty("speed");
		expect(checkpoint.mock.calls[0]?.[1]).toEqual([
			...items,
			expect.objectContaining({
				kind: "modelSwitch",
				state: "switched",
				message: expect.stringContaining("Your Claude plan's usage is used up"),
				modelChange: expect.objectContaining({ modelId: "local/codex/gpt" }),
			}),
		]);
		expect(moved).toHaveBeenCalledWith(
			expect.objectContaining({ model_id: "claude-opus-5-6" }),
			expect.objectContaining({ modelId: "local/codex/gpt" }),
		);
	});
	it("keeps what the first plan's model had used, for the Usage tab", async () => {
		const apiUsage = {
			inputTokens: 100,
			outputTokens: 10,
			uncachedInputTokens: 40,
			cacheReadTokens: 60,
			cacheWriteTokens: 0,
		};
		const { session, checkpoint, options } = turn();
		await runWithPlanSwitch(session, options, async (now) => {
			if (now.turn.model_id === "gpt") return "completed" as const;
			await now.planSpent?.({
				items: [{ ...items[0], apiUsage } as SessionItem],
				messages,
			});
			return "failed" as const;
		});
		expect(checkpoint.mock.calls[0]?.[1]).toContainEqual(
			expect.objectContaining({ kind: "modelSwitch", usageBefore: apiUsage }),
		);
	});
	it("does not go round in circles when both are used up", async () => {
		const { run } = turn();
		const { ran, outcome } = run(["claude-opus-5-6", "gpt"]);
		expect(await outcome).toBe("failed");
		expect(ran).toEqual(["claude-opus-5-6", "gpt"]);
	});
	it("stays where it is when only a paid key is left", async () => {
		const { run, checkpoint } = turn({
			models: () => [model("local/openai/gpt", { billing: "key" })],
		});
		const { ran, outcome } = run(["claude-opus-5-6"]);
		expect(await outcome).toBe("failed");
		expect(ran).toHaveLength(1);
		expect(checkpoint).not.toHaveBeenCalled();
	});
	it("stays where it is when the person switched this off", async () => {
		const { run } = turn({ enabled: async () => false });
		const { ran, outcome } = run(["claude-opus-5-6"]);
		expect(await outcome).toBe("failed");
		expect(ran).toHaveLength(1);
	});
	it("leaves a turn the server also holds to the server", async () => {
		const { run } = turn({}, false);
		const { ran, outcome } = run(["claude-opus-5-6"]);
		expect(await outcome).toBe("failed");
		expect(ran).toHaveLength(1);
	});
});
