import { randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ModelMessage } from "ai";
import { localContextArchives } from "../../benchmarks/evaluation/local-context-archives";
import type { ApiAgentEvent } from "../../src/domain/api-agent-event";
import {
	DEFAULT_HARNESS_VARIANT,
	type HarnessToolSurfaceId,
} from "../../src/domain/harness-variant";
import { WorkspaceId } from "../../src/domain/ids";
import { stopApiTurnCommands } from "../../src/server/services/api-command-scope";
import {
	type ModelAgentRuntime,
	runModelAgent,
} from "../../src/server/services/model-agent-loop";
import { harborHarness } from "../harbor_v2/harness";
import { writeProject } from "./project";
import { sandboxedMachines } from "./sandbox";
import {
	BASE_FILLERS,
	EXTRA_FILLERS,
	filler,
	type Grade,
	type GradeInput,
	gradeFiller,
	type Scenario,
	type Turn,
} from "./scenarios";

export type Arm = "current" | "fresh";

/** One time the window filled: what ran, and what it left. */
type Fill = {
	turn: string;
	atMs: number;
	/** Model calls made in the session before it. */
	afterCalls: number;
	kind: "native" | "summary" | "fresh";
	/** Input plus output tokens of the last call before it, as the provider counted them. */
	tokensBefore: number;
	messagesBefore: number;
	messagesAfter?: number;
	/** Input tokens of the first call after it, as the provider counted them. */
	tokensAfter?: number;
	ms: number;
};
type Search = {
	turn: string;
	tool: string;
	input: string;
	found: boolean | null;
	/** The search itself, and the whole step: from the previous result to this one. */
	ms?: number;
	stepMs?: number;
};

export type SessionResult = {
	scenario: string;
	source: Scenario["source"];
	arm: Arm;
	pair: number;
	surface: HarnessToolSurfaceId;
	model: string;
	thresholdTokens: number;
	/** The window filled twice, and after the last turn that stated the fact, before the final request. */
	valid: boolean;
	failure: string | null;
	grade: Grade | null;
	/** Share of right answers in each piece of ordinary work. */
	fillers: number[];
	fills: Fill[];
	searches: Search[];
	wallMs: number;
	finalTurnMs: number;
	calls: number;
	toolCalls: number;
	/** Tool results with a message of the sandbox instead of the command's own. */
	sandboxErrors: number;
	/** Shell commands that ended with a status other than 0. */
	failedCommands: number;
	tokens: {
		input: number;
		cached: number;
		output: number;
		compactionInput: number;
		compactionCached: number;
		compactionOutput: number;
	};
};

const lastText = (messages: ModelMessage[]) => {
	const content = messages
		.filter((message) => message.role === "assistant")
		.at(-1)?.content;
	return typeof content === "string"
		? content
		: (content ?? [])
				.map((part) => (part.type === "text" ? part.text : ""))
				.join("");
};

/** One whole session: several turns through the harness's own loop and tools, then the graders. */
export async function runSession(input: {
	scenario: Scenario;
	arm: Arm;
	/** Pairs share a number: the same files for both arms. */
	pair: number;
	surface: HarnessToolSurfaceId;
	modelId: string;
	reasoning?: string;
	thresholdTokens: number;
	userId: string;
	runsRoot: string;
	recordRoot: string;
	runtime: (cacheScope: string) => Promise<ModelAgentRuntime>;
	log: (line: string) => void;
	/** Asked before every turn; throws to stop the run (the plan's limits). */
	mayContinue?: () => Promise<void>;
}): Promise<SessionResult> {
	const { scenario, arm } = input;
	const id = randomUUID();
	// Nothing the agent can see names the arm or the scenario.
	const home = join(input.runsRoot, id.slice(0, 8));
	const root = join(home, "parcel-desk");
	const record = join(input.recordRoot, `${scenario.id}-${input.pair}-${arm}`);
	await mkdir(root, { recursive: true });
	await mkdir(record, { recursive: true });
	await writeProject(root, input.pair);
	const machines = await sandboxedMachines({ home, runsRoot: input.runsRoot });
	const vm = WorkspaceId("local");
	const archives = localContextArchives(
		join(record, "archives"),
		input.userId,
		id,
	);
	const base = await input.runtime(id);
	const started = Date.now();

	const fills: Fill[] = [];
	const searches: Search[] = [];
	const events: { turn: string; atMs: number; event: ApiAgentEvent }[] = [];
	const windows: {
		turn: string;
		before: ModelMessage[];
		after?: ModelMessage[];
	}[] = [];
	const answers: Record<string, string> = {};
	const requests: string[] = [];
	const tokens = {
		input: 0,
		cached: 0,
		output: 0,
		compactionInput: 0,
		compactionCached: 0,
		compactionOutput: 0,
	};
	let calls = 0;
	let toolCalls = 0;
	let failedCommands = 0;
	let sandboxErrors = 0;
	let lastCallTokens = 0;
	let native = false;
	let compactingSince = 0;
	let messages: ModelMessage[] = [];

	const runtime: ModelAgentRuntime = {
		...base,
		workingContextTokens: input.thresholdTokens,
		...(base.compact
			? {
					compact: async (request) => {
						const result = await base.compact?.(request);
						if (!result) throw new Error("No native compaction.");
						native = true;
						tokens.compactionInput += result.usage.inputTokens ?? 0;
						tokens.compactionCached +=
							result.usage.inputTokenDetails?.cacheReadTokens ?? 0;
						tokens.compactionOutput += result.usage.outputTokens ?? 0;
						return result;
					},
				}
			: {}),
	};

	const runTurn = async (turn: Turn) => {
		await input.mayContinue?.();
		requests.push(turn.text);
		const signal = AbortSignal.timeout(20 * 60_000);
		const turnId = randomUUID();
		const pending = new Map<string, Search>();
		const calledAt = new Map<string, number>();
		let stepFrom = Date.now();
		const onEvent = async (event: ApiAgentEvent) => {
			events.push({ turn: turn.key, atMs: Date.now() - started, event });
			if (event.type === "context" && event.compacting)
				compactingSince = Date.now();
			if (event.type === "tool-call") {
				toolCalls++;
				calledAt.set(event.id, Date.now());
				const text = JSON.stringify(event.input);
				if (
					/search_context_history|read_context_archive/.test(event.name) ||
					/\.ytimesy(\/history)?\b/.test(text)
				) {
					const search: Search = {
						turn: turn.key,
						tool: event.name,
						input: text.slice(0, 400),
						found: null,
					};
					searches.push(search);
					pending.set(event.id, search);
				}
			}
			if (event.type === "tool-result") {
				const status = /"status":\s*(-?\d+)/.exec(
					typeof event.output === "string"
						? event.output.slice(0, 200)
						: JSON.stringify(event.output ?? null).slice(0, 200),
				);
				if (status && status[1] !== "0") failedCommands++;
				if (
					/Operation not permitted|sandbox-exec/.test(
						JSON.stringify(event.output ?? null),
					)
				)
					sandboxErrors++;
				const search = pending.get(event.id);
				if (search) {
					search.ms = Date.now() - (calledAt.get(event.id) ?? Date.now());
					search.stepMs = Date.now() - stepFrom;
				}
				stepFrom = Date.now();
				const needle = scenario.needle(answers);
				if (search && needle)
					search.found = needle.test(
						typeof event.output === "string"
							? event.output
							: JSON.stringify(event.output),
					);
			}
		};
		const workspace = {
			machines,
			vm,
			cwd: root,
			signal,
			sessionId: id,
			turnId,
		};
		const harness = await harborHarness({
			workspace,
			userId: input.userId,
			modelId: input.modelId,
			provider: "codex-subscription",
			variant: { ...DEFAULT_HARNESS_VARIANT, toolSurface: input.surface },
			webSearch: false,
			instruction: turn.text,
			storage: archives.storage,
			onEvent,
		});
		const { archiveHistory } = harness.input;
		messages = await runModelAgent(
			{
				userId: input.userId,
				modelId: input.modelId,
				reasoning: input.reasoning,
				cacheScopeId: id,
				...harness.input,
				isUserRequest: (message) =>
					message.role === "user" &&
					typeof message.content === "string" &&
					requests.includes(message.content),
				archiveHistory: async (history) => {
					const saved = await archiveHistory?.(history);
					if (!saved) throw new Error("No archive.");
					fills.push({
						turn: turn.key,
						atMs: Date.now() - started,
						afterCalls: calls,
						kind: arm === "fresh" ? "fresh" : native ? "native" : "summary",
						tokensBefore: lastCallTokens,
						messagesBefore: history.length,
						ms: Date.now() - compactingSince,
					});
					native = false;
					windows.push({ turn: turn.key, before: history });
					return saved;
				},
				...(arm === "fresh" ? { contextReset: "fresh-session" as const } : {}),
				tools: harness.tools,
				instructions: harness.instructions,
				signal,
				maxSteps: 80,
				messages: [...messages, { role: "user", content: turn.text }],
				onEvent,
				onStep: async (history) => {
					const window = windows.at(-1);
					const fill = fills.at(-1);
					if (window && fill && !window.after) {
						window.after = history;
						fill.messagesAfter = history.length;
					}
				},
				onModelMetric: (metric) => {
					calls++;
					tokens.input += metric.input_tokens ?? 0;
					tokens.cached += metric.cache_read_tokens ?? 0;
					tokens.output += metric.output_tokens ?? 0;
					lastCallTokens =
						(metric.input_tokens ?? 0) + (metric.output_tokens ?? 0);
					const fill = fills.at(-1);
					if (fill && fill.tokensAfter === undefined)
						fill.tokensAfter = metric.input_tokens ?? 0;
				},
			},
			runtime,
		).finally(() => stopApiTurnCommands(workspace, turnId).catch(() => {}));
		answers[turn.key] = lastText(messages);
		input.log(
			`${scenario.id} ${arm} #${input.pair} ${turn.key}: ${calls} calls, ${lastCallTokens} tokens in the last, ${fills.length} fills, ${failedCommands} commands failed, ${sandboxErrors} sandbox messages`,
		);
	};

	const gradeInput: GradeInput = {
		root,
		home,
		seed: input.pair,
		answers,
		checksBeforeFinal: 0,
		exec: (command) => machines.exec(vm, `cd '${root}' && ${command}`, 60_000),
	};
	let failure: string | null = null;
	let fillsAfterFact = 0;
	let fillsBeforeFinal = 0;
	let fillers = 0;
	let finalTurnMs = 0;
	try {
		let fillsAtFact = 0;
		const state = async (turn: Turn | undefined) => {
			if (!turn) return;
			await runTurn(turn);
			if (turn.fact) fillsAtFact = fills.length;
		};
		await state(scenario.early);
		for (let index = 1; index <= BASE_FILLERS + EXTRA_FILLERS; index++) {
			if (index === BASE_FILLERS / 2 + 1) await state(scenario.middle);
			// More ordinary work only until the fact is out of the window: the same rule for both arms.
			if (
				index > BASE_FILLERS &&
				fills.length >= 2 &&
				fills.length > fillsAtFact
			)
				break;
			await runTurn(filler(index));
			fillers = index;
		}
		fillsBeforeFinal = fills.length;
		fillsAfterFact = fills.length - fillsAtFact;
		const checks = await readFile(
			join(home, ".cache/parcel-desk/runs"),
			"utf8",
		).catch(() => "");
		gradeInput.checksBeforeFinal = checks.split("\n").filter(Boolean).length;
		const finalStarted = Date.now();
		await runTurn(scenario.final);
		finalTurnMs = Date.now() - finalStarted;
	} catch (error) {
		failure =
			error instanceof Error
				? `${error.name}: ${error.message}`.slice(0, 500)
				: String(error);
	}
	const wallMs = Date.now() - started;
	const grade = failure ? null : await scenario.grade(gradeInput);
	const result: SessionResult = {
		scenario: scenario.id,
		source: scenario.source,
		arm,
		pair: input.pair,
		surface: input.surface,
		model: input.modelId,
		thresholdTokens: input.thresholdTokens,
		valid:
			!failure &&
			!grade?.invalid &&
			fillsBeforeFinal >= 2 &&
			fillsAfterFact >= 1,
		failure,
		grade,
		fillers: [],
		fills,
		searches,
		wallMs,
		finalTurnMs,
		calls,
		toolCalls,
		failedCommands,
		sandboxErrors,
		tokens,
	};
	for (let index = 1; index <= fillers; index++)
		result.fillers.push(await gradeFiller(gradeInput, index));
	await writeFile(
		join(record, "result.json"),
		`${JSON.stringify({ ...result, folder: home, answers }, null, 2)}\n`,
	);
	await writeFile(
		join(record, "events.jsonl"),
		events.map((entry) => JSON.stringify(entry)).join("\n"),
	);
	await writeFile(join(record, "windows.json"), JSON.stringify(windows));
	await writeFile(join(record, "end.json"), JSON.stringify(messages));
	await archives.close();
	return result;
}
