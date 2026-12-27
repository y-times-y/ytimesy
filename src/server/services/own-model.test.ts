import { describe, expect, it, vi } from "vitest";
import type { SessionItem } from "#/domain/session-item";
import type { ThreadModel } from "#/domain/y-squared-models";
import { answerOwnModel, type OwnModelHost } from "./own-model";
import { changeModelTools } from "./own-model-tool";

const model = (fields: Partial<ThreadModel> & { id: string }): ThreadModel => ({
	label: fields.id,
	harness: "api",
	route: "route",
	tier: "balanced",
	reasoning: ["low", "high"],
	defaultReasoning: "low",
	speeds: [],
	usable: true,
	billing: "plan",
	...fields,
});
const models = [
	model({ id: "gpt-6-luna", label: "GPT-6 Luna", harness: "codex" }),
	model({ id: "claude-code/opus", label: "Claude Opus" }),
	model({ id: "api/c1/sol", label: "Sol", billing: "key" }),
];
const person = {
	kind: "userMessage",
	id: "u1",
	text: "go",
	sentBy: "person",
} as unknown as SessionItem;

function host(over: Partial<OwnModelHost> = {}) {
	return {
		state: vi.fn(async () => ({ modelId: "gpt-6-luna", helper: false })),
		models: vi.fn(async () => ({ models, askBeforePaid: true })),
		items: vi.fn(async () => [person]),
		apply: vi.fn(async () => true),
		carryOn: vi.fn(async () => true),
		...over,
	} satisfies OwnModelHost;
}
const ask = (
	request: Parameters<typeof answerOwnModel>[0],
	over: Partial<OwnModelHost> = {},
) => {
	const at = host(over);
	return answerOwnModel(request, at, () => 7).then((answer) => ({
		at,
		answer,
	}));
};

describe("answerOwnModel", () => {
	it("records the change and says when it counts", async () => {
		const { at, answer } = await ask({
			model: "claude-code/opus",
			reasoning: "high",
		});
		expect(answer).toMatchObject({
			changed: true,
			modelChange: {
				modelId: "claude-code/opus",
				harness: "api",
				label: "Claude Opus",
				reasoning: "high",
				at: 7,
			},
			next: expect.stringContaining("from your next turn"),
		});
		expect(answer).not.toHaveProperty("endsTurn");
		expect(at.apply).toHaveBeenCalledOnce();
		expect(at.carryOn).not.toHaveBeenCalled();
	});

	it("continue ends the turn only when the next one really starts by itself", async () => {
		const request = { model: "claude-code/opus", continue: true };
		expect((await ask(request)).answer).toMatchObject({ endsTurn: true });
		const { answer } = await ask(request, { carryOn: async () => false });
		expect(answer).not.toHaveProperty("endsTurn");
		expect(answer).toMatchObject({
			changed: true,
			next: expect.stringContaining("person's next message"),
		});
	});

	it("asks before a paid model, also when the setting could not be read", async () => {
		for (const askBeforePaid of [true, undefined]) {
			const { at, answer } = await ask(
				{ model: "api/c1/sol", continue: true },
				{
					models: async () => ({
						models,
						...(askBeforePaid === undefined ? {} : { askBeforePaid }),
					}),
				},
			);
			expect(answer).toMatchObject({
				asked: true,
				endsTurn: true,
				paidModel: { id: "api/c1/sol" },
			});
			expect(at.apply).not.toHaveBeenCalled();
			expect(at.carryOn).not.toHaveBeenCalled();
		}
		const { answer } = await ask(
			{ model: "api/c1/sol" },
			{ models: async () => ({ models, askBeforePaid: false }) },
		);
		expect(answer).toMatchObject({ changed: true });
	});

	it("a helper's change waits for its lead, and never starts a turn", async () => {
		const { at, answer } = await ask(
			{ model: "claude-code/opus", continue: true },
			{ state: async () => ({ modelId: "gpt-6-luna", helper: true }) },
		);
		expect(answer).toMatchObject({
			changed: true,
			next: expect.stringContaining("next round"),
		});
		expect(at.carryOn).not.toHaveBeenCalled();
		expect(at.items).toHaveBeenCalledWith("own");
	});

	it("changes nothing where the model is not the agent's, or the chat is gone", async () => {
		expect(
			(await ask({ reasoning: "high" }, { state: async () => null })).answer,
		).toMatchObject({ changed: false });
		expect(
			(await ask({ reasoning: "high" }, { apply: async () => false })).answer,
		).toMatchObject({ changed: false });
	});
});

describe("change_model", () => {
	const call = (answer: unknown) => {
		const definition = changeModelTools({
			helper: false,
			answer: async () => answer as never,
		}).change_model;
		return definition?.execute?.({} as never, {} as never) as Promise<unknown>;
	};
	it("a refusal is a failed call, with its reason", async () => {
		await expect(call({ changed: false, error: "No." })).rejects.toThrow("No.");
	});
	it("a helper is offered no way to start its own next turn", () => {
		const shape = (helper: boolean) => {
			const schema = changeModelTools({ helper, answer: vi.fn() }).change_model
				?.inputSchema as unknown as { shape: object };
			return Object.keys(schema.shape);
		};
		expect(shape(true)).toEqual(["model", "reasoning"]);
		expect(shape(false)).toEqual(["model", "reasoning", "continue"]);
	});
	it("tells the agent to stop while the person is asked, without repeating the question", async () => {
		const definition = changeModelTools({
			helper: false,
			answer: vi.fn(),
		}).change_model;
		const shown = await definition?.toModelOutput?.({
			output: { asked: true, endsTurn: true, questions: [{}], paidModel: {} },
		} as never);
		expect(JSON.stringify(shown)).toContain("Stop here");
		expect(JSON.stringify(shown)).not.toContain("questions");
	});
});
