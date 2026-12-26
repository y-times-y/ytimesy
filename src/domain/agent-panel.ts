import { parseSteering } from "./agent-steering";
import type { AgentTaskStatus } from "./agent-task";
import { visibleErrorMessage } from "./api-turn-failure";
import {
	BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
	type OpenCommands,
	type RunningBackgroundCommand,
	runningCommandsOfHeldChat,
} from "./background-command";
import {
	type AgentTaskActivity,
	childTaskPromptId,
	isInternalChildTaskMessage,
	isLocalHelperReportMessage,
	withoutWakeTurnStarts,
} from "./child-task-activity";
import { commandActivityTitle } from "./command-activity-title";
import { mcpServerLabel } from "./connector-name";
import { plainFailureText } from "./failure-message";
import { fileChangeActivity } from "./file-change-copy";
import {
	type AgentIcon,
	type AgentKind,
	agentColor,
	HELPER_COLORS,
	type HelperIdentity,
	helperIdentitiesOf,
	helperKind,
	helperName,
	KIND_ICONS,
	KIND_TAGS,
	MAIN_NAME,
} from "./helper-names";
import { helperRunsOn } from "./helper-runs-on";
import { reportSummaryLine } from "./markdown-text";
import { sessionBilling, usageCostUsd } from "./model-pricing";
import type { SessionItem, SessionTurnStatus } from "./session-item";
import { splitReportHeader } from "./subagent";
import { toolActivity } from "./tool-detail";
import { lastTurnEnd } from "./turn-end";

/**
 * The chat's agents list under the composer: the lead (the chat's own
 * agent) and the helpers it started for the current request, each with a
 * stable short name and colour, its status and a live line of what it is doing.
 * Pure rules; the view is src/features/sessions/agent-panel.tsx.
 */

export {
	type AgentIcon,
	type AgentKind,
	type HelperKind,
	helperKind,
} from "./helper-names";

/** "free": the lead's turn ended while its helpers or background runs work on. */
export type AgentPanelStatus = "working" | "free" | "done" | "failed" | "idle";

/** Time and tokens on a row's right. */
export type AgentMetric = {
	/** Epoch ms the agent (or the lead's request, or a sidekick's round) started. */
	readonly startedAt: number;
	/** Set once it ended: the time shown is then its total duration. */
	readonly endedAt?: number;
	/** It ended at a time nobody recorded: no time is shown, never a running clock. */
	readonly untimed?: true;
	readonly tokens?: {
		readonly input: number;
		readonly output: number;
		/** Input read from the prompt cache (part of `input`). */
		readonly cached?: number;
		/** Null when a price is unknown. */
		readonly costUsd: number | null;
		/** Plan-billed: the dollars are a list-price estimate. */
		readonly estimated: boolean;
	};
};

/**
 * A background command the chat or one of its helpers started, as its read
 * model gives it (backgroundRunsFromReadModel); adapted into a Background row.
 */
export type BackgroundRun = {
	readonly id: string;
	/** The command, or its short label (backgroundCommandLabel). */
	readonly command: string;
	readonly status: "running" | "exited" | "failed";
	readonly exitCode?: number | null;
	readonly startedAt: number;
	readonly endedAt?: number | null;
	/** The chat asked to be woken by it (chat-wake.ts): shown as a waiting line, not in the list. */
	readonly wake?: true;
	/** The chat or helper whose command it is. */
	readonly chatId: string;
};

/** A steering message to a helper that its next step has not taken yet. */
export type QueuedSteering = {
	readonly id: string;
	readonly from: "parent" | "user";
	readonly text: string;
};

export type AgentPanelRow = {
	/** The helper's session id; the lead's row uses LEAD_ROW_ID. */
	readonly id: string;
	/** "Main", a helper's short name ("build-1"), a command's label. */
	readonly name: string;
	readonly kind: AgentKind;
	/** A background command's tag ("Background"); a helper's name says its kind. */
	readonly tag: string | null;
	/** A helper's task, shown beside its short name. */
	readonly task?: string;
	readonly icon: AgentIcon;
	/** A CSS colour for its icon (helper-names.ts). */
	readonly color: string;
	readonly status: AgentPanelStatus;
	/**
	 * One sentence-case line that carries the state: what it does now
	 * ("Reading app.ts"), or its state ("Done", "Waiting for you", "Exited 0").
	 */
	readonly doing: string;
	/** More on the line, on hover: a finished helper's report line, a command. */
	readonly doingDetail?: string;
	readonly queued: number;
	readonly title: string;
	readonly metric?: AgentMetric;
	/** A helper's model and reasoning level ("GPT-6 Luna · Low"). */
	readonly runsOn?: string;
	/** The user can write to it: running, or a sidekick resting between rounds. */
	readonly messageable: boolean;
};

export const LEAD_ROW_ID = "lead";

/** Short name, task, icon and colour of every helper of the chat (helper-names.ts). */
export function helperIdentities(
	tasks: readonly Pick<
		AgentTaskActivity,
		"id" | "createdAt" | "title" | "subagent"
	>[],
) {
	return helperIdentitiesOf(
		tasks.map((task) => ({
			id: task.id,
			createdAt: task.createdAt,
			title: task.title,
			kind: helperKind(task),
		})),
	);
}

export function helperStatus(status: AgentTaskStatus): AgentPanelStatus {
	if (status === "working" || status === "waiting" || status === "draft")
		return "working";
	if (status === "done") return "done";
	if (status === "failed") return "failed";
	return "idle";
}

export function leadStatus(turnStatus: SessionTurnStatus): AgentPanelStatus {
	if (turnStatus === "running") return "working";
	if (turnStatus === "completed") return "done";
	if (turnStatus === "failed") return "failed";
	return "idle";
}

const GERUNDS: Record<string, string> = {
	ran: "running",
	read: "reading",
	viewed: "viewing",
	wrote: "writing",
	created: "creating",
	edited: "editing",
	deleted: "deleting",
	searched: "searching",
	found: "finding",
	waited: "waiting",
	stopped: "stopping",
	opened: "opening",
	took: "taking",
	checked: "checking",
	sent: "sending",
	run: "running",
	check: "checking",
	inspect: "inspecting",
	build: "building",
	install: "installing",
	search: "searching",
	list: "listing",
};

/** "Edited" -> "editing", "Run tests" -> "running tests". */
function gerund(phrase: string) {
	const [first = "", ...rest] = phrase.trim().split(/\s+/);
	const verb = GERUNDS[first.toLowerCase()] ?? first.toLowerCase();
	return [verb, ...rest].join(" ").trim();
}

function commandPhrase(command: string) {
	const title = commandActivityTitle(command);
	if (title === "Run shell command" || title === "Run shell commands")
		return "running a command";
	return gerund(title);
}

/** What one activity item says the agent is doing, present tense. */
export function activityPhrase(item: SessionItem): string | null {
	switch (item.kind) {
		case "commandExecution":
			return commandPhrase(item.command);
		case "fileChange": {
			const change = fileChangeActivity(item.changes);
			return change.name
				? `${gerund(change.verb)} ${change.name}`
				: `editing ${item.changes.length} files`;
		}
		case "mcpToolCall":
			return `using ${mcpServerLabel(item.server)}`;
		case "webSearch":
			return "searching the web";
		case "reasoning":
			return "thinking";
		case "dynamicToolCall": {
			if (item.tool === "agent") return "starting a helper";
			if (item.tool === "agent_send") return "messaging a helper";
			const activity = toolActivity(item);
			if (activity.mcpServer) return `using ${activity.verb}`;
			if (activity.verb === "Ran" && activity.target)
				return commandPhrase(activity.target);
			const verb = gerund(activity.verb);
			if (activity.verb === "Searched" || !activity.target) return verb;
			return `${verb} ${activity.target}`;
		}
		default:
			return null;
	}
}

const isRunningItem = (item: SessionItem) =>
	"status" in item && item.status === "inProgress";

function firstLine(text: string | null | undefined, max = 90) {
	const line =
		text
			?.split("\n")
			.map((part) => part.replace(/^[#>*\-\s]+/, "").trim())
			.find(Boolean) ?? "";
	return line.length > max ? `${line.slice(0, max - 1).trimEnd()}…` : line;
}

/** A helper's report without its "[agent 3 writer finished · …]" header line. */
function reportBody(summary: string | null | undefined) {
	return summary ? splitReportHeader(summary).body : summary;
}

function lastAgentText(items: readonly SessionItem[]) {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item?.kind === "agentMessage" && !isInternalChildTaskMessage(item.text))
			return item.text;
	}
	return "";
}

/**
 * The live line under an agent's name. While it works the newest running
 * step wins (its tool's verb and target), then its latest activity; before
 * any activity, its task title. A finished agent shows how it ended.
 */
export function agentDoing(input: {
	readonly status: AgentPanelStatus;
	readonly items: readonly SessionItem[];
	readonly title: string;
	readonly summary?: string | null;
	/** It rests until it is woken (helper-wait.ts), and its summary says for what. */
	readonly waits?: boolean;
}): string {
	if (input.waits) return firstLine(input.summary) || "waiting";
	const items = withoutWakeTurnStarts(input.items);
	if (input.status === "done")
		return (
			firstLine(reportBody(input.summary)) ||
			firstLine(lastAgentText(items)) ||
			"finished"
		);
	if (input.status === "failed") {
		const error = [...items].reverse().find((item) => item.kind === "error");
		return error?.kind === "error"
			? `failed: ${firstLine(visibleErrorMessage(error), 70)}`
			: "failed";
	}
	if (input.status === "idle") return "waiting";
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item && isRunningItem(item)) {
			const phrase = activityPhrase(item);
			if (phrase) return phrase;
		}
	}
	const last = items.at(-1);
	if (!last || last.kind === "userMessage")
		return firstLine(input.title) || "starting";
	if (last.kind === "agentMessage") return "writing its report";
	return activityPhrase(last) ?? "thinking";
}

/** The latest request the user typed in the lead's chat. */
function latestPrompt(items: readonly SessionItem[]) {
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (
			item?.kind === "userMessage" &&
			!isInternalChildTaskMessage(item.text) &&
			!isLocalHelperReportMessage(item.text)
		)
			return item;
	}
	return null;
}

/**
 * The helpers of the current request: started for it, still working, or
 * active since it was sent. Finished ones stay until the user's next message.
 */
export function currentRequestHelpers(
	tasks: readonly AgentTaskActivity[],
	leadItems: readonly SessionItem[],
): AgentTaskActivity[] {
	const prompt = latestPrompt(leadItems);
	if (!prompt) return [...tasks];
	const sentAt = prompt.timing?.startedAt;
	return tasks.filter(
		(task) =>
			helperStatus(task.status) === "working" ||
			childTaskPromptId(task, leadItems) === prompt.id ||
			(sentAt !== undefined && Date.parse(task.updatedAt) >= sentAt),
	);
}

export function queuedSteeringFor(task: AgentTaskActivity) {
	return task.queuedSteering ?? [];
}

/** "reading app.ts" -> "Reading app.ts". */
export function sentenceCase(text: string) {
	return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * A helper row's line: what it does while it works, else its state once.
 * A finished helper's report line moves behind the hover.
 */
export function helperRowLine(
	status: AgentPanelStatus,
	doing: string,
): { readonly doing: string; readonly doingDetail?: string } {
	if (status === "done")
		return doing && doing !== "finished"
			? { doing: "Done", doingDetail: doing }
			: { doing: "Done" };
	return { doing: sentenceCase(doing) };
}

/**
 * A helper's time: its sidekick round, or its whole run. A finished one's
 * end is its last turn's recorded end; its row's update time moves on later
 * (its report, its fork's cleanup), so it stands in only for older turns.
 */
export function helperMetric(task: AgentTaskActivity): AgentMetric {
	const round = task.subagent?.budget?.sidekick?.roundStartedAt;
	const startedAt = Date.parse(round ?? task.createdAt);
	// Waiting to be woken is no work: its clock rests with its turn.
	const ended =
		task.status === "waiting" || helperStatus(task.status) !== "working";
	const spend = task.subagent?.spend;
	const end = ended
		? (lastTurnEnd(task.items) ?? Date.parse(task.updatedAt))
		: null;
	return {
		startedAt,
		...(end !== null ? { endedAt: Math.max(startedAt, end) } : {}),
		...(spend
			? {
					tokens: {
						input: spend.inputTokens,
						output: spend.outputTokens,
						...(spend.cacheReadTokens ? { cached: spend.cacheReadTokens } : {}),
						costUsd: spend.costUsd,
						estimated: spend.planBilled,
					},
				}
			: {}),
	};
}

/** The lead's time and tokens for the current request (the latest prompt's turn). */
export function leadMetric(input: {
	readonly items: readonly SessionItem[];
	readonly turnStatus: SessionTurnStatus;
	readonly harness?: string | null;
	readonly listedModelId?: string | null;
}): AgentMetric | undefined {
	const prompt = latestPrompt(input.items);
	const startedAt = prompt?.timing?.startedAt;
	if (!prompt || startedAt === undefined) return undefined;
	const usage = prompt.apiUsage;
	// The request's last turn: its own, or a wake-up turn a report started since.
	const completedAt = lastTurnEnd(input.items) ?? undefined;
	const running = input.turnStatus === "running";
	if (!running && !completedAt && !usage) return undefined;
	return {
		startedAt,
		...(running
			? {}
			: completedAt
				? { endedAt: Math.max(startedAt, completedAt) }
				: { untimed: true as const }),
		...(usage
			? {
					tokens: {
						input: usage.inputTokens ?? 0,
						output: usage.outputTokens ?? 0,
						...(usage.cacheReadTokens ? { cached: usage.cacheReadTokens } : {}),
						costUsd: usageCostUsd(
							usage,
							sessionBilling({
								harness: input.harness ?? "api",
								listedModelId: input.listedModelId ?? null,
							}),
						),
						estimated: input.harness === "codex",
					},
				}
			: {}),
	};
}

/** A background command's short name: "dev server", "test suite", or its program. */
export function backgroundLabel(command: string) {
	const text = command.replace(/\s+/g, " ").trim();
	// Words about the command, not the command ("Wait for the Mac tests").
	if (/^[A-Z][a-z]+ /.test(text))
		return /\bdev server\b/i.test(text) ? "dev server" : "command";
	if (
		/\b(dev|serve|start|preview)\b/.test(text) ||
		/\bvite\b(?! build)/.test(text)
	)
		return "dev server";
	if (/\b(test|vitest|jest|pytest)\b/.test(text)) return "test suite";
	if (/\bbuild\b/.test(text)) return "build";
	if (/\b(watch|tsc -w)\b/.test(text)) return "watcher";
	if (/\b(lint|biome|eslint)\b/.test(text)) return "lint";
	const program = text.split(" ")[0]?.split("/").at(-1) ?? "";
	return program || "command";
}

/**
 * The background commands read model (readBackgroundCommandsFn: running
 * commands by chat id, for the chat and its helpers) as list input: each
 * command once, oldest first.
 */
export function backgroundRunsFromReadModel(
	byChat: Readonly<Record<string, readonly RunningBackgroundCommand[]>>,
): BackgroundRun[] {
	const runs = new Map<string, BackgroundRun>();
	for (const [chatId, commands] of Object.entries(byChat))
		for (const command of commands)
			runs.set(command.id, {
				id: command.id,
				chatId,
				command: command.label,
				status: command.status,
				startedAt: command.startedAt,
				...(command.wake ? { wake: true as const } : {}),
			});
	return [...runs.values()].sort((a, b) => a.startedAt - b.startedAt);
}

/**
 * The background commands of a chat this computer holds (the desktop app's
 * local chats): the server keeps no transcript of it, so its read finds none
 * for the chat itself. The computer says which run (`open`), and the chat's
 * items for what the running turn just started; what the
 * server read for the other chats asked (its helpers) is kept.
 */
export function backgroundRunsOfHeldChat(input: {
	readonly chatId: string;
	readonly items: readonly SessionItem[];
	/** Absent from an app that does not say: the items alone then. */
	readonly open?: OpenCommands | undefined;
	readonly server: Readonly<
		Record<string, readonly RunningBackgroundCommand[]>
	>;
	readonly now: number;
}): BackgroundRun[] {
	return backgroundRunsFromReadModel({
		...input.server,
		[input.chatId]: runningCommandsOfHeldChat(
			input.items,
			input.open,
			input.now,
			BACKGROUND_COMMAND_DEFAULT_MAX_SECONDS,
		),
	});
}

/** At most this many chats per read (readBackgroundCommandsFn's limit). */
export const BACKGROUND_READ_MAX_CHATS = 20;

/** The chats whose background commands the list reads: the chat, then its newest helpers. */
export function backgroundReadChatIds(
	chatId: string | undefined,
	helpers: readonly { readonly id: string; readonly createdAt: string }[],
): string[] {
	if (!chatId) return [];
	const newest = [...helpers].sort((left, right) =>
		right.createdAt.localeCompare(left.createdAt),
	);
	return [...new Set([chatId, ...newest.map((helper) => helper.id)])].slice(
		0,
		BACKGROUND_READ_MAX_CHATS,
	);
}

/**
 * How often the list rereads background commands: while the chat or its
 * helpers work (a step records a start or an exit), and while commands run
 * between turns. There the read is how the open chat learns a command ended:
 * the exit is recorded just before it starts Main's wake-up turn, and seeing
 * it opens the progress stream (WAKE_WATCH_MS), so a quick read lets that
 * turn stream instead of arriving whole after it ends. Nothing runs: no read.
 */
export function backgroundPollMs(input: {
	readonly agentsWorking: boolean;
	readonly running: number;
}): number | false {
	return input.agentsWorking || input.running > 0 ? 5_000 : false;
}

/** Background commands as rows, named by what they run. */
export function backgroundRows(
	runs: readonly BackgroundRun[],
): AgentPanelRow[] {
	return runs.map((run) => {
		const status: AgentPanelStatus =
			run.status === "running"
				? "working"
				: run.status === "failed"
					? "failed"
					: "done";
		return {
			id: `background:${run.id}`,
			name: backgroundLabel(run.command),
			kind: "background",
			tag: KIND_TAGS.background,
			icon: KIND_ICONS.background,
			color: agentColor("background"),
			status,
			// Running: the command is what it does; ended: how it ended, once.
			doing:
				run.status === "running"
					? run.command
					: run.status === "failed"
						? "Failed"
						: `Exited ${run.exitCode ?? 0}`,
			...(run.status === "running" ? {} : { doingDetail: run.command }),
			queued: 0,
			title: run.command,
			metric: {
				startedAt: run.startedAt,
				...(run.endedAt ? { endedAt: run.endedAt } : {}),
			},
			messageable: false,
		};
	});
}

/** The lead's row, then one per helper of the current request in start order. */
export function agentPanelRows(input: {
	readonly tasks: readonly AgentTaskActivity[];
	readonly leadItems: readonly SessionItem[];
	readonly leadTurnStatus: SessionTurnStatus;
	readonly leadTitle?: string;
	readonly leadHarness?: string | null;
	readonly leadModelId?: string | null;
	readonly background?: readonly BackgroundRun[];
}): {
	readonly lead: AgentPanelRow;
	readonly helpers: AgentPanelRow[];
	readonly background: AgentPanelRow[];
} {
	const identities = helperIdentities(input.tasks);
	const helpers = currentRequestHelpers(input.tasks, input.leadItems)
		// Start order, as the names count (helperIdentitiesOf).
		.sort(
			(left, right) =>
				left.createdAt.localeCompare(right.createdAt) ||
				left.id.localeCompare(right.id),
		)
		.map((task): AgentPanelRow => {
			const identity = identities.get(task.id);
			const status = helperStatus(task.status);
			const kind = identity?.kind ?? helperKind(task);
			const restingSidekick =
				kind === "sidekick" &&
				status !== "working" &&
				!!task.subagent?.budget?.sidekick &&
				!task.subagent.budget.sidekick.retired;
			return {
				id: task.id,
				name: identity?.name ?? helperName(task.title),
				kind,
				tag: null,
				task: identity?.task ?? helperName(task.title),
				icon: KIND_ICONS[kind],
				color: identity?.color ?? HELPER_COLORS[0],
				status,
				// The task shows beside the name, so the line starts at "Starting".
				...helperRowLine(
					status,
					agentDoing({
						status,
						items: task.items,
						title: "",
						summary: task.summary,
						waits: task.status === "waiting",
					}),
				),
				queued: queuedSteeringFor(task).length,
				title: task.title,
				metric: helperMetric(task),
				...taskRunsOn(task),
				// A helper of a chat on this computer is read-only here: no server holds it to send to.
				messageable: !task.local && (status === "working" || restingSidekick),
			};
		});
	const background = backgroundRows(input.background ?? []);
	const helpersWork = helpers.some((row) => row.status === "working");
	const othersWork =
		helpersWork || background.some((row) => row.status === "working");
	const turn = leadStatus(input.leadTurnStatus);
	const status: AgentPanelStatus =
		turn === "working" ? "working" : othersWork ? "free" : turn;
	return {
		lead: {
			id: LEAD_ROW_ID,
			name: MAIN_NAME,
			kind: "main",
			tag: null,
			icon: KIND_ICONS.main,
			color: agentColor("main"),
			status,
			doing:
				status === "working"
					? sentenceCase(
							agentDoing({ status, items: input.leadItems, title: "" }) ||
								"thinking",
						)
					: status === "free"
						? `Free while ${helpersWork ? "subagents work" : "commands run"}`
						: status === "failed"
							? "Failed"
							: "Waiting for you",
			queued: 0,
			title: input.leadTitle ?? "",
			metric: leadMetric({
				items: input.leadItems,
				turnStatus: input.leadTurnStatus,
				harness: input.leadHarness,
				listedModelId: input.leadModelId,
			}),
			messageable: true,
		},
		helpers,
		background,
	};
}

/** "45s", "2m 05s", "1h 04m". */
export function formatElapsed(ms: number) {
	const seconds = Math.max(0, Math.floor(ms / 1000));
	if (seconds < 60) return `${seconds}s`;
	const minutes = Math.floor(seconds / 60);
	if (minutes < 60)
		return `${minutes}m ${String(seconds % 60).padStart(2, "0")}s`;
	return `${Math.floor(minutes / 60)}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** "850", "9k", "21k", "1.2M". */
export function formatTokens(count: number) {
	if (count < 1000) return String(Math.max(0, Math.round(count)));
	if (count < 999_500) return `${Math.round(count / 1000)}k`;
	return `${(count / 1_000_000).toFixed(1)}M`;
}

/** The right-hand metric: "2m 05s · 21k tokens"; time only without tokens. */
export function metricText(metric: AgentMetric, now: number) {
	// None counted yet (a helper starting) shows no "0 tokens".
	const tokens = metric.tokens
		? metric.tokens.input + metric.tokens.output || null
		: null;
	if (metric.untimed)
		return tokens === null ? "" : `${formatTokens(tokens)} tokens`;
	const time = formatElapsed((metric.endedAt ?? now) - metric.startedAt);
	return tokens === null ? time : `${time} · ${formatTokens(tokens)} tokens`;
}

/** The metric's hover: the input / cached / output split and cost. */
export function metricDetail(metric: AgentMetric) {
	if (!metric.tokens) return null;
	const { input, output, cached, costUsd, estimated } = metric.tokens;
	const cost =
		costUsd === null
			? "cost unknown"
			: `${estimated ? "about " : ""}$${costUsd < 0.01 && costUsd > 0 ? costUsd.toFixed(3) : costUsd.toFixed(2)}${estimated ? " at list price" : ""}`;
	return [
		`${formatTokens(input)} in`,
		cached ? `${formatTokens(cached)} cached` : null,
		`${formatTokens(output)} out`,
		cost,
	]
		.filter(Boolean)
		.join(" · ");
}

/** More rows than this and finished helpers fold into "+N done". */
export const AGENT_PANEL_UNFOLDED = 4;

/** Active helpers first; finished ones fold away when the list is long. */
export function foldAgentRows(
	helpers: readonly AgentPanelRow[],
	max = AGENT_PANEL_UNFOLDED,
) {
	const active = helpers.filter(
		(row) =>
			row.status === "working" ||
			row.status === "idle" ||
			row.status === "free",
	);
	const finished = helpers.filter(
		(row) => row.status === "done" || row.status === "failed",
	);
	if (helpers.length <= max) return { shown: [...helpers], folded: [] };
	return { shown: active, folded: finished };
}

function taskRunsOn(
	task: Pick<AgentTaskActivity, "listedModelId" | "subagent">,
): { readonly runsOn?: string } {
	const runsOn = helperRunsOn({
		listedModelId: task.listedModelId,
		reasoning: task.subagent?.reasoning,
	});
	return runsOn ? { runsOn } : {};
}

/**
 * A helper's finish card in its parent's chat: "build-1 finished · Fix
 * pricing rounding · 1m 12s", over its report's first line. The full report
 * and its facts (steps, time, tokens) are the card's hover detail.
 */
export function helperFinishCard(
	task: AgentTaskActivity,
	identity?: Pick<HelperIdentity, "name" | "task">,
): {
	readonly name: string;
	readonly verb: "finished" | "failed" | "unstarted";
	/** The verb as shown: "Couldn't start" for a helper that never got going. */
	readonly label: string;
	readonly task: string;
	readonly duration: string;
	readonly line: string;
	readonly detail: string;
	readonly runsOn?: string;
} {
	const failed = helperStatus(task.status) === "failed";
	const items = withoutWakeTurnStarts(task.items);
	const body = reportBody(task.summary)?.trim() ?? "";
	const error = failed
		? [...items].reverse().find((item) => item.kind === "error")
		: undefined;
	// Failed with no report and no work: the start itself failed (the parent
	// was told why). A muted "Couldn't start", not a red failure.
	const unstarted =
		failed &&
		!error &&
		!body &&
		!items.some((item) => item.kind !== "userMessage");
	const line = unstarted
		? "Nothing was changed. Ask for it again in a moment."
		: error?.kind === "error"
			? firstLine(plainFailureText(visibleErrorMessage(error)), 240)
			: reportSummaryLine(body) || reportSummaryLine(lastAgentText(items));
	const metric = helperMetric(task);
	const meta = task.summary ? splitReportHeader(task.summary).meta : null;
	// The header's facts only; it repeats the outcome and the name.
	const facts = (meta?.split(" · ") ?? []).filter((part) =>
		/^(\d|~?\$|round )/.test(part),
	);
	return {
		name: identity?.name ?? helperName(task.title),
		verb: unstarted ? "unstarted" : failed ? "failed" : "finished",
		label: unstarted ? "Couldn't start" : failed ? "failed" : "finished",
		task: identity?.task ?? helperName(task.title),
		duration:
			metric.endedAt === undefined
				? ""
				: formatElapsed(metric.endedAt - metric.startedAt),
		line,
		...taskRunsOn(task),
		detail: [body || line, facts.join(" · ")].filter(Boolean).join("\n\n"),
	};
}

/** Who sent a message in a helper's transcript: its parent's name, or "You". */
export function steeringSender(
	text: string,
	parentName: string,
): { readonly from: string; readonly text: string } {
	const steering = parseSteering(text);
	if (!steering) return { from: parentName, text };
	return {
		from: steering.from === "user" ? "You" : parentName,
		text: steering.text,
	};
}

/**
 * Where a helper's finish line goes in its parent's timeline: after the
 * last row of the turn it started in, before that turn's closing answer.
 * `items` keep the silent starts of wake-up turns (childTaskPublicItems):
 * the report wakes Main in a turn of its own, and the line goes in that
 * turn's group, before its answer. While that turn has no rows yet (or the
 * helper finished after Main's answer and its wake-up turn is still to
 * come), the line goes last, under Main's answer, where that turn will
 * show: the same place it ends up, never above the earlier answer.
 * Undefined when its start is unknown or the line goes last.
 */
export function finishLineAnchorId(
	items: readonly SessionItem[],
	startAnchorId: SessionItem["id"] | undefined,
	/** When the helper finished (ms), to tell a report Main is yet to wake for. */
	finishedAt?: number,
): SessionItem["id"] | undefined {
	const start = startAnchorId
		? items.findIndex((item) => item.id === startAnchorId)
		: -1;
	if (start < 0) return undefined;
	const next = items.findIndex(
		(item, index) => index > start && item.kind === "userMessage",
	);
	const last = (next < 0 ? items.length : next) - 1;
	let end = last;
	if (end > start && items[end]?.kind === "agentMessage") end -= 1;
	const woke = items
		.slice(start + 1, last + 1)
		.some((item) => item.kind === "notice" && item.wake === true);
	if (
		!woke &&
		next < 0 &&
		end < last &&
		finishedAt !== undefined &&
		finishedAt > (turnCompletedAt(items, start) ?? Number.POSITIVE_INFINITY)
	)
		return undefined;
	return items[end]?.id;
}

/** When the turn holding `index` ended, as its prompt records it. */
function turnCompletedAt(items: readonly SessionItem[], index: number) {
	for (let at = index; at >= 0; at--) {
		const item = items[at];
		if (item?.kind === "userMessage") return item.timing?.completedAt;
	}
	return undefined;
}
