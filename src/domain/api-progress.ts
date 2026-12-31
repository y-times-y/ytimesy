import { PLAN_TEXT_LIMIT, PROPOSE_PLAN_TOOL } from "./agent-plan";
import { PLAN_TOOL } from "./agent-todos";
import type { ApiAgentEvent } from "./api-agent-event";
import { startedBackgroundRecord } from "./background-command";
import {
	CANVAS_TOOL,
	canvasItem,
	isCanvasDisplayTool,
	shownCanvas,
	withBoundedCanvasHistory,
} from "./canvas";
import {
	CODE_MODE_TOOL,
	type CodeModeResult,
	storedCodeModeResult,
} from "./code-mode";
import {
	HTML_PREVIEW_TOOL,
	HTML_RENDER_TOOL,
	renderedPage,
} from "./html-render";
import { SessionItemId } from "./ids";
import {
	REQUEST_COMPUTER_USE_TOOL,
	requestedComputerUse,
} from "./local-computer";
import { CALL_MCP_TOOL_TOOL, calledMcpTool } from "./mcp-tool-call";
import { CHANGE_MACHINE_TOOL, ownMachineLine } from "./own-machine";
import {
	CHANGE_MODEL_TOOL,
	ownModelLine,
	reportedModelChange,
} from "./own-model";
import { askedPaidModel } from "./paid-model";
import { PAID_MODEL_ASKING_TOOLS } from "./paid-model-tools";
import {
	pushApprovalNotShownMessage,
	REQUEST_PUSH_APPROVAL_TOOL,
	requestedPushApproval,
} from "./push-approval";
import {
	REQUEST_PROJECT_SECRET_TOOL,
	REQUESTABLE_SECRET_KINDS,
	type RequestableSecretKind,
	type RequestedSecret,
	SECRET_REASON_LIMIT,
	SECRET_REQUEST_LIMIT,
} from "./secret-request";
import type { SessionItem, UserMessageItem } from "./session-item";
import { publicToolDetail } from "./tool-detail";
import { ASK_USER_TOOL, askedQuestions } from "./user-question";

/**
 * The chat's newest context reading. Claude Code names its window only as a
 * turn ends: until then a reading has no window, and the last one named sizes it
 * (the ring said "No usage reported yet" for the whole turn).
 */
export function recordedContextUsage(
	items: readonly SessionItem[],
): UserMessageItem["contextUsage"] {
	let newest: UserMessageItem["contextUsage"];
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index];
		if (item.kind !== "userMessage" || !item.contextUsage) continue;
		const reading = item.contextUsage;
		newest ??= reading;
		if (!newest.context) {
			if (reading.context) newest = { ...newest, context: reading.context };
		} else if (reading.context?.modelContextWindow)
			return newest.context.modelContextWindow
				? newest
				: {
						...newest,
						context: {
							...newest.context,
							modelContextWindow: reading.context.modelContextWindow,
						},
					};
		if (newest.context?.modelContextWindow) return newest;
	}
	return newest;
}

export function applyApiProgress(
	items: readonly SessionItem[],
	turnId: string,
	event: ApiAgentEvent,
): SessionItem[] {
	const next = applyProgress(items, turnId, event);
	if (
		event.type !== "tool-result" ||
		event.name !== REQUEST_PUSH_APPROVAL_TOOL ||
		requestedPushApproval(event.output, event.failed)
	)
		return next;
	// No card was shown (nothing refused to ask about, a failed call): the chat
	// says so plainly beside the tool call, never a silent failure.
	const noticeId = SessionItemId(`${turnId}:${event.id}:not-shown`);
	if (next.some((item) => item.id === noticeId)) return next;
	return [
		...next,
		{
			kind: "notice",
			id: noticeId,
			message: pushApprovalNotShownMessage(event.output),
		},
	];
}

const isRetry = (item: SessionItem) =>
	item.kind === "reasoning" &&
	(item.step?.cloud === true || item.step?.ownAgent === true);

function applyProgress(
	before: readonly SessionItem[],
	turnId: string,
	event: ApiAgentEvent,
): SessionItem[] {
	let items = before;
	// The retry shown ends with whatever comes next (Claude Code on this
	// computer keeps its own step, claude-live-step.ts).
	if (event.type !== "usage" && event.type !== "context") {
		if (items.some(isRetry)) items = items.filter((item) => !isRetry(item));
		if (event.type === "retrying")
			return event.why
				? [
						...items,
						{
							kind: "reasoning",
							id: SessionItemId(`${turnId}:step`),
							summaries: [],
							step: {
								doing: "retrying",
								why: event.why,
								...(event.ownAgent ? { ownAgent: true } : { cloud: true }),
								startedAt: Date.now(),
							},
						},
					]
				: [...items];
	}
	if (event.type === "usage" || event.type === "context") {
		let index = items.length - 1;
		while (index >= 0 && items[index].kind !== "userMessage") index--;
		return items.map((item, position) =>
			position === index && item.kind === "userMessage"
				? event.type === "usage"
					? { ...item, apiUsage: event.usage }
					: {
							...item,
							contextUsage: {
								...item.contextUsage,
								...(event.context ? { context: event.context } : {}),
								compacting: event.compacting,
							},
						}
				: item,
		);
	}
	if (event.type === "finish")
		return items.map((item) =>
			item.kind === "agentMessage"
				? { ...item, streaming: false }
				: item.kind === "reasoning" && item.durationSeconds == null
					? { ...item, durationSeconds: 0 }
					: item,
		);
	if (event.type === "retract") {
		const retracted = new Set(event.ids.map((id) => `${turnId}:${id}`));
		return items.filter((item) => !retracted.has(item.id));
	}
	const id = SessionItemId(`${turnId}:${event.id}`);
	const existing = items.find((item) => item.id === id);
	let next: SessionItem;
	if (event.type === "reasoning-end")
		return items.map((item) =>
			item.id === id && item.kind === "reasoning"
				? { ...item, durationSeconds: event.durationSeconds }
				: item,
		);
	if (event.type === "text-delta")
		next = {
			kind: "agentMessage",
			id,
			text:
				(existing?.kind === "agentMessage" ? existing.text : "") + event.text,
			streaming: true,
		};
	else if (event.type === "reasoning-delta")
		next = {
			kind: "reasoning",
			id,
			summaries: [
				(existing?.kind === "reasoning" ? existing.summaries.join("") : "") +
					event.text,
			],
		};
	else if (event.type === "tool-result" && event.name === PROPOSE_PLAN_TOOL) {
		// Only a successful call proposes: the tool returns the plan it accepted.
		// A call rejected by validation or a hook leaves no plan waiting.
		const output = event.output as { proposed?: unknown; plan?: unknown };
		const plan = event.failed || output?.proposed !== true ? null : output.plan;
		if (typeof plan !== "string" || !plan.trim()) return [...items];
		next = {
			kind: "planProposal",
			id,
			text: plan.trim().slice(0, PLAN_TEXT_LIMIT),
		};
	} else if (event.type === "tool-call" && event.name === PROPOSE_PLAN_TOOL)
		return [...items];
	else if (
		event.type === "tool-result" &&
		event.name === REQUEST_PROJECT_SECRET_TOOL &&
		requestedSecret(event.output, event.failed)
	) {
		// Only an accepted request waits for the user; a refused one stays a tool call.
		const output = requestedSecret(event.output, event.failed);
		if (!output) return [...items];
		next = { kind: "secretRequest", id, ...output };
	} else if (
		event.type === "tool-result" &&
		event.name === REQUEST_PUSH_APPROVAL_TOOL &&
		requestedPushApproval(event.output, event.failed)
	) {
		// Only a card the tool showed waits for the user; a refused call stays a tool call.
		const request = requestedPushApproval(event.output, event.failed);
		if (!request) return [...items];
		next = { kind: "pushApproval", id, ...request };
	} else if (
		event.type === "tool-call" &&
		event.name === REQUEST_PUSH_APPROVAL_TOOL
	)
		return [...items];
	else if (
		event.type === "tool-result" &&
		event.name === REQUEST_COMPUTER_USE_TOOL &&
		requestedComputerUse(event.output, event.failed)
	) {
		// Only a card the tool showed waits for the person; a refused call stays a tool call.
		const request = requestedComputerUse(event.output, event.failed);
		if (!request) return [...items];
		next = { kind: "computerUseRequest", id, ...request };
	} else if (
		event.type === "tool-call" &&
		event.name === REQUEST_COMPUTER_USE_TOOL
	)
		return [...items];
	else if (
		event.type === "tool-result" &&
		event.name === ASK_USER_TOOL &&
		askedQuestions(event.output, event.failed)
	) {
		// Only an accepted question waits for the user; a refused one stays a tool call.
		const questions = askedQuestions(event.output, event.failed);
		if (!questions) return [...items];
		next = { kind: "userQuestion", id, questions };
	} else if (event.type === "tool-call" && event.name === ASK_USER_TOOL)
		return [...items];
	else if (
		event.type === "tool-result" &&
		PAID_MODEL_ASKING_TOOLS.includes(event.name) &&
		askedPaidModel(event.output, event.failed)
	) {
		// The person is asked before a model that bills their key (paid-model.ts).
		const asked = askedPaidModel(event.output, event.failed);
		if (!asked) return [...items];
		next = { kind: "userQuestion", id, ...asked };
	} else if (
		event.type === "tool-result" &&
		event.name === CHANGE_MODEL_TOOL &&
		reportedModelChange(event.output, event.failed)
	) {
		const modelChange = reportedModelChange(event.output, event.failed);
		if (!modelChange) return [...items];
		next = {
			kind: "notice",
			id,
			message: ownModelLine(modelChange),
			modelChange,
		};
	} else if (
		event.type === "tool-result" &&
		event.name === CHANGE_MACHINE_TOOL &&
		ownMachineLine(event.output, event.failed)
	) {
		const message = ownMachineLine(event.output, event.failed);
		if (!message) return [...items];
		next = { kind: "notice", id, message };
	} else if (event.type === "tool-call" && event.name === CHANGE_MODEL_TOOL)
		return [...items];
	else if (
		event.type === "tool-result" &&
		isCanvasDisplayTool(event.name) &&
		shownCanvas(event.output, event.failed)
	) {
		// A shown canvas is its own card; the HTML the call carried is not repeated.
		const shown = shownCanvas(event.output, event.failed);
		if (!shown) return [...items];
		const added = existing
			? items.map((item) => (item.id === id ? canvasItem(id, shown) : item))
			: [...items, canvasItem(id, shown)];
		return withBoundedCanvasHistory(added);
	} else if (
		event.type === "tool-result" &&
		event.name === HTML_RENDER_TOOL &&
		renderedPage(event.output, event.failed)
	) {
		// A page shown inline is its own item in the thread: the canvas item, marked inline.
		const page = renderedPage(event.output, event.failed);
		if (!page) return [...items];
		const shown: SessionItem = {
			kind: "canvas",
			id,
			title: page.title,
			revision: 1,
			html: page.html,
			inline: { height: page.height },
		};
		const added = existing
			? items.map((item) => (item.id === id ? shown : item))
			: [...items, shown];
		return withBoundedCanvasHistory(added);
	} else if (
		event.type === "tool-call" &&
		(event.name === HTML_RENDER_TOOL || event.name === HTML_PREVIEW_TOOL)
	) {
		// Its input is a whole page: the card keeps the title and the size.
		const { title, html } = (event.input ?? {}) as {
			title?: unknown;
			html?: unknown;
		};
		next = {
			kind: "dynamicToolCall",
			id,
			tool: event.name,
			input: publicToolDetail({
				...(typeof title === "string" ? { title: title.slice(0, 200) } : {}),
				...(typeof html === "string"
					? { size: `${Math.round(html.length / 102.4) / 10} KB` }
					: {}),
			}),
			status: "inProgress",
		};
	} else if (event.type === "tool-call" && event.name === CANVAS_TOOL) {
		// Its input is a whole document: the card shows the title until it is shown.
		const { title, path } = (event.input ?? {}) as {
			title?: unknown;
			path?: unknown;
		};
		next = {
			kind: "dynamicToolCall",
			id,
			tool: CANVAS_TOOL,
			input: publicToolDetail({
				title: typeof title === "string" ? title.slice(0, 200) : "",
				...(typeof path === "string" ? { path: path.slice(0, 500) } : {}),
			}),
			status: "inProgress",
		};
	} else if (
		(event.type === "tool-call" || event.type === "tool-result") &&
		event.name === PLAN_TOOL
	)
		// The turn's checklist item shows each accepted update (applyPlanUpdate),
		// so the calls themselves add no cards.
		return [...items];
	else if (event.type === "tool-call" || event.type === "tool-result") {
		// A generic MCP call shows as the MCP tool it named, as a direct call would.
		const mcp =
			event.type === "tool-call" && event.name === CALL_MCP_TOOL_TOOL
				? calledMcpTool(event.input)
				: null;
		next = {
			kind: "dynamicToolCall",
			id,
			tool:
				mcp?.name ??
				(event.name === CALL_MCP_TOOL_TOOL &&
				existing?.kind === "dynamicToolCall"
					? existing.tool
					: event.name),
			...(existing?.kind === "dynamicToolCall"
				? { input: existing.input, output: existing.output }
				: {}),
			...(event.type === "tool-call"
				? { input: publicToolDetail(mcp ? mcp.arguments : event.input) }
				: {
						output:
							// A run's record is bounded so it still parses for its card.
							event.name === CODE_MODE_TOOL &&
							!event.failed &&
							event.output &&
							typeof event.output === "object"
								? publicToolDetail(
										storedCodeModeResult(event.output as CodeModeResult),
									)
								: publicToolDetail(withoutImageBytes(event.output), "output"),
					}),
			status:
				event.type === "tool-call"
					? "inProgress"
					: event.failed
						? "failed"
						: "completed",
		};
		const background =
			existing?.kind === "dynamicToolCall" && existing.background
				? existing.background
				: event.type === "tool-result" && !event.failed
					? startedBackgroundRecord(event.output, Date.now())
					: null;
		if (background) next = { ...next, background };
	} else return [...items];
	return existing
		? items.map((item) => (item.id === id ? next : item))
		: [...items, next];
}

/**
 * A viewed image's result carries its bytes for the model (toModelOutput); the
 * card and the stored transcript keep only what the image is, not its base64.
 */
export function withoutImageBytes(value: unknown): unknown {
	if (!value || typeof value !== "object" || Array.isArray(value)) return value;
	const record = value as Record<string, unknown>;
	if (typeof record.base64 !== "string") return value;
	const { base64, ...rest } = record;
	return {
		...rest,
		image: `[${Math.round((base64.length * 3) / 4 / 1024)} KB, not stored]`,
	};
}

/**
 * The secrets an accepted request_project_secret call asked for, if any:
 * its list, or the one name an older call returned.
 */
function requestedSecret(
	value: unknown,
	failed: boolean | undefined,
): { secrets: RequestedSecret[] } | null {
	const output = value as {
		requested?: unknown;
		secrets?: unknown;
	} | null;
	if (failed || output?.requested !== true) return null;
	const asked = Array.isArray(output.secrets) ? output.secrets : [output];
	const secrets: RequestedSecret[] = [];
	for (const entry of asked.slice(0, SECRET_REQUEST_LIMIT)) {
		const secret = entry as {
			name?: unknown;
			kind?: unknown;
			reason?: unknown;
			replace?: unknown;
		};
		if (
			typeof secret?.name !== "string" ||
			!REQUESTABLE_SECRET_KINDS.includes(secret.kind as RequestableSecretKind)
		)
			return null;
		secrets.push({
			name: secret.name,
			secretKind: secret.kind as RequestableSecretKind,
			reason:
				typeof secret.reason === "string"
					? secret.reason.slice(0, SECRET_REASON_LIMIT)
					: "",
			...(secret.replace === true ? { replace: true } : {}),
		});
	}
	return secrets.length ? { secrets } : null;
}
