import { APICallError } from "ai";
import { describe, expect, it } from "vitest";
import { apiModelFailureMessage } from "./api-turn-failure";
import { SessionItemId } from "./ids";
import {
	CONTINUE_WAIT_MS,
	continueOnStep,
	planModelToContinueOn,
	rejectedKeyItemId,
} from "./rejected-key";
import type { SessionItem } from "./session-item";

const sent = (id: string): SessionItem => ({
	kind: "userMessage",
	id: SessionItemId(id),
	text: "Hello",
});
const failed = (message: string): SessionItem => ({
	kind: "error",
	id: SessionItemId("t1:error"),
	message,
});
const refused = apiModelFailureMessage(
	new APICallError({
		message: "Invalid or revoked API key",
		url: "https://models.example.com/v1/chat/completions",
		requestBodyValues: {},
		statusCode: 401,
	}),
);

describe("rejectedKeyItemId", () => {
	it("finds the failure of a refused key, as the server words it", () => {
		expect(rejectedKeyItemId([sent("u1"), failed(refused)])).toBe("t1:error");
	});
	it("leaves other failures, answered ones and chats with none alone", () => {
		expect(
			rejectedKeyItemId([sent("u1"), failed("The model is overloaded.")]),
		).toBeNull();
		expect(
			rejectedKeyItemId([sent("u1"), failed(refused), sent("u2")]),
		).toBeNull();
		expect(rejectedKeyItemId([])).toBeNull();
	});
	it("leaves a chain that already tried the plans alone", () => {
		expect(
			rejectedKeyItemId([
				failed(`Claude Agent is down. Switching to X didn't work: ${refused}`),
			]),
		).toBeNull();
	});
});

const opus = {
	harnessId: "api",
	modelId: "claude-code/claude-opus-5-6",
	label: "Claude Opus 5.6",
} as const;
const sonnet = {
	harnessId: "api",
	modelId: "claude-code/claude-sonnet-5-6",
	label: "Claude Sonnet 5.6",
} as const;
const terra = {
	harnessId: "codex",
	modelId: "gpt-6.1-terra",
	label: "GPT-6.1 Terra",
} as const;

describe("planModelToContinueOn", () => {
	it("prefers the plan model used last, else the first plan's first", () => {
		const plans = [[opus, sonnet], [terra]];
		expect(planModelToContinueOn(plans, [undefined, terra.modelId])).toBe(
			terra,
		);
		expect(planModelToContinueOn(plans, ["api/own-key/deepseek"])).toBe(opus);
	});
	it("offers nothing without a plan", () => {
		expect(planModelToContinueOn([[], []], ["x"])).toBeNull();
	});
});

describe("continueOnStep", () => {
	const asked = { ...terra, chat: "c1", at: 0 };
	const ready = {
		chat: "c1",
		harnessId: "codex",
		modelId: terra.modelId,
		blocked: false,
		at: 1,
	};
	it("sends once the composer holds that model", () => {
		expect(continueOnStep(asked, ready)).toBe("send");
	});
	it("waits while the composer holds the refused key's model", () => {
		expect(continueOnStep(asked, { ...ready, harnessId: "api" })).toBe("wait");
		expect(continueOnStep(asked, { ...ready, modelId: "old" })).toBe("wait");
		expect(continueOnStep(asked, { ...ready, blocked: true })).toBe("wait");
	});
	it("is dropped in another chat or after its time", () => {
		expect(continueOnStep(asked, { ...ready, chat: "c2" })).toBe("drop");
		expect(continueOnStep(asked, { ...ready, at: CONTINUE_WAIT_MS + 1 })).toBe(
			"drop",
		);
	});
});
