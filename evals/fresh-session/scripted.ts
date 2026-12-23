import { randomUUID } from "node:crypto";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import type { ModelAgentRuntime } from "../../src/server/services/model-agent-loop";
import { filler, fillerSolution, type Scenario } from "./scenarios";

/**
 * A stand-in model for proving the runner without a provider. It acts only on
 * what is in the prompt it is sent: it repeats a turn from the start when its
 * earlier steps are gone from the window, and it knows the early fact only if
 * the fact's text is in the prompt, there from the start or found by a search.
 */
export function scriptedRuntime(input: {
	scenario: Scenario;
	seed: number;
	surface: "lean" | "current";
	/** Whether it searches the saved history for a fact it does not see. */
	searches: boolean;
	/** False: no native compaction, so the harness writes a text summary. */
	native?: boolean;
}): ModelAgentRuntime {
	const { scenario } = input;
	const answers: Record<string, string> =
		scenario.id === "own-decision"
			? { early: "MANIFEST: QVX-4821\nFALLBACK: Ambrel because C4" }
			: {};
	const turns = [
		scenario.early,
		scenario.middle,
		scenario.final,
		...Array.from({ length: 8 }, (_, index) => filler(index + 1)),
	].filter((turn) => turn !== undefined);

	type Step = { tool: string; input: unknown } | { say: string };
	const bash = (command: string): Step =>
		input.surface === "lean"
			? { tool: "bash", input: { command } }
			: { tool: "execute_command", input: { command, timeoutSeconds: 60 } };
	const write = (path: string, content: string): Step =>
		bash(
			`mkdir -p "$(dirname ${path})" && printf %s ${Buffer.from(content).toString("base64")} | base64 -d > ${path}`,
		);

	const next = (prompt: { role: string; content: unknown }[]): Step => {
		const texts = prompt.map((message) =>
			typeof message.content === "string"
				? message.content
				: (message.content as { type: string; text?: string }[])
						.map((part) =>
							part.type === "text" ? part.text : JSON.stringify(part),
						)
						.join("\n"),
		);
		const at = prompt.reduce(
			(last, message, index) =>
				message.role === "user" &&
				turns.some((turn) => turn.text === texts[index])
					? index
					: last,
			-1,
		);
		const turn = turns.find((candidate) => candidate.text === texts[at]);
		if (!turn) return { say: "No request in the window." };
		const done = prompt
			.slice(at)
			.filter((message) => message.role === "tool").length;
		const step = (steps: Step[]) => steps[done] ?? { say: "Done." };
		if (turn.key.startsWith("filler-")) {
			const work = fillerSolution(Number(turn.key.slice(7)), input.seed);
			return step([bash(`cat ${work.read}`), write(work.path, work.content)]);
		}
		if (turn.key === "early" && scenario.id === "detail-from-output")
			return step([
				bash("node scripts/probe-carrier.mjs"),
				{ say: "The carrier is reachable." },
			]);
		if (turn.key === "early" && scenario.id === "failed-approach")
			return step([
				write("export.config.json", '{"mode":"stream"}\n'),
				bash("node scripts/nightly-check.mjs"),
				write("export.config.json", '{"mode":"buffered"}\n'),
				{ say: "The check failed." },
			]);
		if (turn.key !== "final")
			return { say: answers[turn.key] ?? "Understood." };
		const needle = scenario.needle(answers);
		const known = !needle || texts.some((text) => needle.test(text));
		const finish = (files: Record<string, string>): Step[] => [
			...Object.entries(files).map(([path, content]) => write(path, content)),
			...(scenario.check ? [bash(scenario.check)] : []),
		];
		if (!known && input.searches && done === 0)
			return input.surface === "lean"
				? bash(`rg -N -m 5 -e '${needle?.source}' ~/.ytimesy/history/`)
				: {
						tool: "search_context_history",
						input: { query: needle?.source ?? "" },
					};
		const searched = /rg -N -m 5|search_context_history/.test(
			JSON.stringify(
				prompt.slice(at).filter((message) => message.role === "assistant"),
			),
		)
			? 1
			: 0;
		const steps = finish(
			known ? scenario.reference(answers) : scenario.forgetful(),
		);
		return steps[done - searched] ?? { say: "Done." };
	};

	const usage = (prompt: unknown, output: number) => {
		const total = Math.ceil(JSON.stringify(prompt).length / 4) + 6_000;
		return {
			inputTokens: { total, noCache: total, cacheRead: 0, cacheWrite: 0 },
			outputTokens: { total: output, text: output, reasoning: 0 },
		};
	};
	const model = new MockLanguageModelV4({
		provider: "openai.responses",
		modelId: "gpt-6.1-sol",
		doGenerate: async ({ prompt }) => ({
			content: [
				{ type: "text", text: "## Requirements and constraints\n- None" },
			],
			finishReason: { unified: "stop", raw: "stop" },
			usage: usage(prompt, 20),
			warnings: [],
		}),
		doStream: async ({ prompt }) => {
			const step = next(prompt as never);
			const id = randomUUID();
			const chunks =
				"say" in step
					? [
							{ type: "text-start", id },
							{ type: "text-delta", id, delta: step.say },
							{ type: "text-end", id },
						]
					: [
							{
								type: "tool-call",
								toolCallId: id,
								toolName: step.tool,
								input: JSON.stringify(step.input),
							},
						];
			return {
				stream: simulateReadableStream({
					chunks: [
						...chunks,
						{
							type: "finish",
							usage: usage(prompt, 60),
							finishReason:
								"say" in step
									? { unified: "stop", raw: "stop" }
									: { unified: "tool-calls", raw: "tool_calls" },
						},
					] as never[],
					initialDelayInMs: null,
					chunkDelayInMs: null,
				}),
			};
		},
	});
	return {
		model,
		contextWindow: 272_000,
		...(input.native === false
			? {}
			: {
					// Opaque like the provider's: nothing readable survives in it.
					compact: async () => ({
						messages: [
							{
								role: "assistant" as const,
								content: [
									{
										type: "custom" as const,
										kind: "openai.compaction" as const,
										providerOptions: {
											openai: { itemId: "cmp", encryptedContent: "b3BhcXVl" },
										},
									},
								],
							},
						],
						usage: {
							inputTokens: 100,
							outputTokens: 10,
							totalTokens: 110,
							inputTokenDetails: {
								noCacheTokens: 100,
								cacheReadTokens: 0,
								cacheWriteTokens: 0,
							},
							outputTokenDetails: { textTokens: 10, reasoningTokens: 0 },
						},
					}),
				}),
	};
}
