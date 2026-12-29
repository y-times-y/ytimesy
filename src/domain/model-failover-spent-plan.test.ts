import { expect, it } from "vitest";
import { claudeCodeTurnRevision } from "./claude-code-route";
import {
	chosenRoute,
	decideFailover,
	excludedFailoverConnections,
	type FailoverConnection,
	failoverCandidates,
	type ModelRoute,
	nextTurnFailover,
	prepaidKind,
	routeConnectionKey,
	routeKey,
	type TurnFailover,
} from "./model-failover";
import { subscriptionTurnRevision } from "./subscription-turn";

const chatgpt: FailoverConnection = {
	key: "codex",
	label: "Codex",
	kind: "subscription",
	revision: "",
	models: ["gpt-6.3-astra", "gpt-6.2-sol", "gpt-6.1-sol", "gpt-6.2-astra"].map(
		(id) => ({ id, label: id }),
	),
};
const claude: FailoverConnection = {
	key: "claude-code",
	label: "Claude Code",
	kind: "subscription",
	revision: "",
	models: ["claude-opus-5-6", "claude-opus-5-5"].map((id) => ({
		id,
		label: id,
	})),
};
const paidKey: FailoverConnection = {
	key: "xai-key",
	label: "xAI",
	kind: "key",
	provider: "compatible",
	baseUrl: "https://api.x.ai/v1",
	revision: "r1",
	models: [{ id: "grok-4.7", label: "Grok 4.7" }],
};
const onChatgpt = chosenRoute({
	connection_id: null,
	connection_revision: subscriptionTurnRevision(undefined, false),
	model_id: "gpt-6.3-astra",
});
const onClaude = chosenRoute({
	connection_id: null,
	connection_revision: claudeCodeTurnRevision(),
	model_id: "claude-opus-5-5",
});

/** A turn whose plans in `spent` answer every model with their usage limit. */
function run(
	original: ModelRoute,
	connections: readonly FailoverConnection[],
	spent: readonly string[],
) {
	let previous: TurnFailover | null = null;
	const asked: string[] = [];
	for (;;) {
		const serving: ModelRoute = previous?.route ?? original;
		if (!spent.includes(routeConnectionKey(serving)))
			return { asked, end: routeConnectionKey(serving) };
		const kind = connections.find(
			(row) => row.key === routeConnectionKey(serving),
		)?.kind;
		const decision = decideFailover({
			policy: "any-model",
			switches: previous?.switches ?? 0,
			serving,
			candidates: failoverCandidates({
				original,
				connections,
				tried: [
					...(previous?.tried ?? []),
					routeKey(original),
					routeKey(serving),
				],
				excludedConnections: excludedFailoverConnections(
					previous,
					serving,
					"usage-limit",
				),
			}),
			askBeforePaid: true,
			canAsk: true,
			servingPrepaid: kind ? prepaidKind(kind) : true,
			reason: "usage-limit",
		});
		if (decision.kind !== "switch")
			return {
				asked,
				end:
					decision.kind === "ask"
						? `ask ${decision.candidate.connectionKey}`
						: "stop",
			};
		asked.push(decision.candidate.connectionKey);
		previous = nextTurnFailover(
			previous,
			{ route: serving, label: { model: "", connection: "" } },
			decision.candidate,
			"usage-limit",
		);
	}
}

it("goes from a spent ChatGPT plan straight to the Claude plan", () => {
	expect(run(onChatgpt, [chatgpt, claude], ["codex"])).toEqual({
		asked: ["claude-code"],
		end: "claude-code",
	});
});

it("goes from a spent Claude plan straight to the ChatGPT plan", () => {
	expect(run(onClaude, [chatgpt, claude], ["claude-code"])).toEqual({
		asked: ["codex"],
		end: "codex",
	});
});

it("stops at once when the only plan is spent, instead of trying its other models", () => {
	expect(run(onChatgpt, [chatgpt], ["codex"])).toEqual({
		asked: [],
		end: "stop",
	});
});

it("asks about the paid key at once when no plan is left", () => {
	expect(run(onChatgpt, [chatgpt, paidKey], ["codex"])).toEqual({
		asked: [],
		end: "ask xai-key",
	});
	expect(
		run(onChatgpt, [chatgpt, claude, paidKey], ["codex", "claude-code"]),
	).toEqual({ asked: ["claude-code"], end: "ask xai-key" });
});
