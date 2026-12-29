import { describe, expect, it } from "vitest";
import {
	claudeCodePrompt,
	withoutUnfinishedRequests,
} from "./claude-code-stream";
import { nextPlanModel, switchedPlanHistory } from "./plan-switch";
import type { SessionItem } from "./session-item";
import type { ThreadModel } from "./y-squared-models";

const model = (id: string, over: Partial<ThreadModel> = {}): ThreadModel => ({
	id,
	label: id,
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
const OPUS = "local/claude-code/claude-opus-5-6";
const HAIKU = "local/claude-code/claude-haiku-5-5";
const BIG = "local/codex/big";
const SMALL = "local/codex/small";
const GROK = "local/xai/grok-4.7";
const GROK_BALANCED = "local/xai/grok-4.6";
const KEY = "local/openai/gpt-6-sol";
const models = [
	model(KEY, { billing: "key" }),
	model(OPUS),
	model(HAIKU, { tier: "fast" }),
	model(SMALL, { tier: "fast" }),
	model(BIG),
];

describe("the next subscription's model", () => {
	it("is one of the same class on the other plan", () => {
		expect(nextPlanModel({ models, from: OPUS })?.model.id).toBe(BIG);
		expect(nextPlanModel({ models, from: HAIKU })?.model.id).toBe(SMALL);
		expect(nextPlanModel({ models, from: BIG })?.model.id).toBe(OPUS);
	});
	it("is never a paid key, the spent plan, or one already tried", () => {
		expect(
			nextPlanModel({ models: [models[0], models[1]] as never, from: OPUS }),
		).toBeNull();
		expect(nextPlanModel({ models, from: OPUS, tried: ["codex"] })).toBeNull();
		expect(
			nextPlanModel({ models: [model(BIG, { usable: false })], from: OPUS }),
		).toBeNull();
	});
	it("only leaves a subscription: a paid key's own limit moves nowhere", () => {
		expect(nextPlanModel({ models, from: KEY })).toBeNull();
	});
	it("takes a Grok plan in and out, as the cloud does", () => {
		const grok = [
			model(OPUS),
			model(GROK),
			model(GROK_BALANCED, { tier: "balanced" }),
		];
		expect(nextPlanModel({ models: grok, from: OPUS })?.model.id).toBe(GROK);
		expect(nextPlanModel({ models: grok, from: GROK })?.model.id).toBe(OPUS);
		expect(nextPlanModel({ models: grok, from: GROK_BALANCED })?.model.id).toBe(
			OPUS,
		);
	});
	it("never moves onto an xAI key, nor off one", () => {
		for (const billing of ["key", undefined] as const) {
			const keyed = [model(OPUS), model(GROK, { billing })];
			expect(nextPlanModel({ models: keyed, from: OPUS })).toBeNull();
			expect(nextPlanModel({ models: keyed, from: GROK })).toBeNull();
		}
	});
	it("still finds one for a model of no known class", () => {
		expect(
			nextPlanModel({
				models: [model(BIG, { tier: null })],
				from: "local/claude-code/opus",
			})?.model.id,
		).toBe(BIG);
	});
	it("keeps the reasoning level where the new model has it", () => {
		expect(
			nextPlanModel({ models, from: OPUS, reasoning: "high" })?.reasoning,
		).toBe("high");
		expect(
			nextPlanModel({ models, from: OPUS, reasoning: "max" })?.reasoning,
		).toBe("low");
	});
});

describe("what the next model reads", () => {
	const asked = [{ role: "user" as const, content: "Fix the parser" }];
	const note = { from: "Opus via Claude", to: "Big via Codex" };
	const did = [
		{ kind: "userMessage", id: "u", text: "Fix the parser" },
		{ kind: "agentMessage", id: "t:1", text: "Reading it first." },
		{
			kind: "commandExecution",
			id: "t:2",
			command: "sed -n 1,80p parser.ts",
			status: "completed",
		},
	] as unknown as SessionItem[];

	it("is just the request when nothing was done yet", () => {
		expect(
			switchedPlanHistory({ messages: asked, items: did.slice(0, 1), ...note }),
		).toEqual(asked);
	});
	it("holds what Claude Code said and ran, which its messages do not", () => {
		const said = JSON.stringify(
			switchedPlanHistory({ messages: asked, items: did, ...note }),
		);
		expect(said).toContain("Fix the parser");
		expect(said).toContain("Reading it first.");
		expect(said).toContain("sed -n 1,80p parser.ts");
	});
	it("still carries the request when Claude Code is the next one", () => {
		const messages = switchedPlanHistory({
			messages: asked,
			items: did,
			...note,
		});
		const { messages: kept, unfinished } = withoutUnfinishedRequests(messages);
		expect(unfinished).toBe(false);
		const prompt = claudeCodePrompt(kept, false);
		expect(prompt).toContain("Fix the parser");
		expect(prompt).toContain("Carry on");
	});
	it("does not repeat work the messages already hold", () => {
		const held = [
			...asked,
			{ role: "assistant" as const, content: "Reading it first." },
		];
		const text = JSON.stringify(
			switchedPlanHistory({ messages: held, items: did, ...note }),
		);
		expect(text.split("Reading it first.")).toHaveLength(2);
	});
});
