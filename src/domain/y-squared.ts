import { z } from "zod";
import { artifactInstructions } from "./artifact";
import { SHOW_CANVAS_TOOL } from "./canvas";
import { CANVAS_SOURCE_PAGE, CANVAS_SOURCE_PAGE_LIMIT } from "./canvas-text";
import { isClaudeCodeRoute } from "./claude-code-route";
import {
	COMPUTER_SUPER_AGENT_APP_CHANGE,
	cloudAppChangeInstructions,
} from "./open-customize";
import { REFERENCE_WRITING_RULE } from "./reference-writing";
import type { SessionItem } from "./session-item";
import type { ChatWaitingOn } from "./sidebar-chats";
import { parsePeerMessage } from "./thread-peer";
import { ASK_USER_TOOL } from "./user-question";
import {
	forwardAttachmentsField,
	Y_SQUARED_VIEW_IMAGE_TOOL,
} from "./y-squared-images";
import {
	startThreadModelFields,
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
	ySquaredModelPolicy,
} from "./y-squared-models";
import {
	Y_SQUARED_QUIET_REPLY,
	Y_SQUARED_SCHEDULE_LIMIT,
	Y_SQUARED_SCHEDULE_TOOL,
} from "./y-squared-proactive";

/**
 * Y² ("Y-squared", Y x Y = ytimesy): one chat per Y project, pinned above
 * its threads. It never works on code and never works inside a thread: it
 * reads every thread (what it waits on from the person, whether it is
 * working, its last reply and pull request) and tells the person what is
 * going on. It holds the project's view across threads, the job DeepSeek's
 * single router does for all of them.
 */

export const Y_SQUARED_TITLE = "Y²";

/**
 * What the person sees as this chat's name (sidebar section, chat header,
 * Overview tab, empty state). The stored title above stays "Y²" and is never
 * shown for it.
 */
export const SUPER_AGENT_NAME = "Super agent";

/**
 * Whether the open chat is the project's Super agent. The chat list decides
 * when it has the chat; until it arrives, the project does (it carries its
 * Super agent chat's id), so the Super agent screen never shows as an ordinary
 * chat while the list loads.
 */
export function openChatIsSuperAgent(input: {
	readonly activeChat?: { readonly role?: string } | undefined;
	readonly activeSessionId?: string | null | undefined;
	readonly project?:
		| {
				readonly ySquaredId?: string | null;
				readonly ySquaredIds?: readonly string[] | null;
		  }
		| undefined;
}): boolean {
	if (input.activeChat) return input.activeChat.role === "y2";
	const id = input.activeSessionId;
	return Boolean(
		id &&
			(input.project?.ySquaredId === id ||
				input.project?.ySquaredIds?.includes(id)),
	);
}

/**
 * The chat a project's Super agent row opens before the chat list has it: the
 * cloud Super agent's id, else the computer's (a project of the computer has
 * no cloud one, only its store's Super agent chat, unlisted until it runs).
 */
export function superAgentChatId(project: {
	readonly ySquaredId?: string | null;
	readonly ySquaredIds?: readonly string[] | null;
}): string | null {
	return project.ySquaredId || project.ySquaredIds?.[0] || null;
}

/**
 * Y² has no machine, and Claude Code (the user's Claude subscription) runs the
 * `claude` CLI on one, unless the user has a Claude runner box
 * (claude-runner.ts): there the CLI runs with no machine at all and only
 * ytimesy's tools. Without a runner a Y² turn is never started on that route:
 * the picker leaves those models out and the server refuses the send up front.
 */
export const Y_SQUARED_CLAUDE_RUNNER_REFUSAL =
	"Y² on a Claude subscription needs the Claude runner, which isn't enabled for your account. Pick a Codex, Grok or API-key model for this chat.";
export const Y_SQUARED_CLAUDE_CODE_REFUSAL = Y_SQUARED_CLAUDE_RUNNER_REFUSAL;
/** A Y² turn on Claude whose runner box cannot be reached. */
export const Y_SQUARED_CLAUDE_RUNNER_UNREACHABLE =
	"The Claude runner is unreachable right now; try again or pick another model for Y².";
/** Shown in the composer when Y²'s remembered model is a Claude Code one. */
export const Y_SQUARED_CLAUDE_CODE_NOTE =
	"Y² on a Claude subscription needs the Claude runner, which isn't enabled for your account.";

/** The models Y² may use: everything but the Claude Code routes. */
export function withoutClaudeCodeModels<T extends { readonly id: string }>(
	models: readonly T[],
): T[] {
	return models.filter((model) => !isClaudeCodeRoute(model.id));
}
export const Y_SQUARED_THREADS_TOOL = "threads";
export const Y_SQUARED_THREAD_TOOL = "thread";
export const Y_SQUARED_START_THREAD_TOOL = "start_thread";
export const Y_SQUARED_MESSAGE_THREAD_TOOL = "message_thread";
export const Y_SQUARED_STOP_THREAD_TOOL = "stop_thread";
export const Y_SQUARED_RETRY_THREAD_TOOL = "retry_thread";
export const Y_SQUARED_ARCHIVE_THREAD_TOOL = "archive_thread";
export const Y_SQUARED_SETTLED_THREADS_TOOL = "settled_threads";
export const Y_SQUARED_ARCHIVE_SETTLED_TOOL = "archive_settled";
export const Y_SQUARED_REUSE_CANDIDATES_TOOL = "reuse_candidates";
/** The project's other Super agents (src/domain/super-agents.ts), and who this one is. */
export const Y_SQUARED_AGENTS_TOOL = "agents";
/** A request to another Super agent; its answer comes back into this chat (src/domain/agent-exchange.ts). */
export const Y_SQUARED_MESSAGE_AGENT_TOOL = "message_agent";
export const Y_SQUARED_AGENTS_DESCRIPTION =
	"Who you are (your name and role) and the project's other Super agents: each one's name, id and role. Call it before handing work to another agent or when a role decides what you should do.";
export const Y_SQUARED_MESSAGE_AGENT_DESCRIPTION = `Send a request to another Super agent of this project (an id from \`${Y_SQUARED_AGENTS_TOOL}\`): to hand off work that fits its role or to ask it a question. You may do it on your own, without the person asking, unless "Ask me first" is on for you. Its final answer comes back into this chat by itself and wakes you: end your turn after sending, never poll. Write the request self-contained (it cannot see this chat).`;
export {
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
} from "./y-squared-models";
export const Y_SQUARED_READ_CANVAS_TOOL = "read_canvas";
export const Y_SQUARED_SHOW_CANVAS_TOOL = SHOW_CANVAS_TOOL;

/**
 * Most `start_thread` calls one Y² turn may make. A bound against a runaway
 * loop, not a thread cap: the per-user turn concurrency (32), the usage
 * windows and the Freestyle and Cloudflare budgets decide what actually runs.
 */
export const Y_SQUARED_MAX_STARTS_PER_TURN = 8;
/** Longest brief or message Y² may send to a thread, in characters. */
export const Y_SQUARED_MESSAGE_LIMIT = 8_000;
export const Y_SQUARED_TITLE_LIMIT = 120;

export const Y_SQUARED_THREAD_DESCRIPTION =
	"One thread's details and what it produced: its status, times, last request, pull request, and its FULL final reply (a very long one shows its start and end), any questions it asked the person, a plan it proposed, and the canvases it showed. Read this when a thread finished or needs the person, then tell the person the substance. Pass the id from the threads list.";
export const Y_SQUARED_READ_CANVAS_DESCRIPTION =
	"Read one canvas of a thread (its latest revision) as text, never the whole document. The result names the revision, the document's size and its file, then the person's newest feedback on it (the notes they pinned and sent, if any), then its outline: headings, paragraphs, lists and tables, with [image: alt] and [svg: title] where pictures are. At most 12,000 characters of outline per call; a longer canvas has more parts: pass part 2, 3, … for the rest. Only if you need the HTML itself (a selector, a style), pass offset (and limit, default 8,000, at most 20,000 characters) to read that window of the source instead; long data: URIs come as placeholders. Pass the thread's id and the canvas's title from the thread tool.";
export const Y_SQUARED_SHOW_CANVAS_DESCRIPTION =
	"Show the latest revision of one canvas of a thread in THIS chat, so the person sees it, steps between revisions and pins notes on it here instead of opening the thread. Pass the thread's id and the canvas's title from the thread tool. You read only a short confirmation, never the document. Call it again after the thread publishes a new revision of the same title.";
export const readCanvasInput = z.object({
	id: z.string().min(1).max(64).describe("The thread's id"),
	title: z.string().min(1).max(120).describe("The canvas's title"),
	part: z
		.number()
		.int()
		.min(1)
		.max(100)
		.optional()
		.describe("Which part of a long canvas's outline (from 1); default 1"),
	offset: z
		.number()
		.int()
		.min(0)
		.optional()
		.describe(
			"Read the HTML source from this character (from 0) instead of the outline",
		),
	limit: z
		.number()
		.int()
		.min(1)
		.max(CANVAS_SOURCE_PAGE_LIMIT)
		.optional()
		.describe(
			`Characters of HTML source to read with offset; default ${CANVAS_SOURCE_PAGE.toLocaleString("en-US")}`,
		),
});
export const showCanvasInput = z.object({
	id: z.string().min(1).max(64).describe("The thread's id"),
	title: z.string().min(1).max(120).describe("The canvas's title"),
});
export const Y_SQUARED_START_THREAD_DESCRIPTION =
	"Start a new thread (a root chat with its own Y and its own machine) in this project. The brief is the thread's first message and must be self-contained: the goal, the constraints and what done looks like, since the thread knows nothing of this chat. Optional `model` (with `reasoning`, `speed`): choose it for the task by the model policy (cheap and fast for research and small fixes, strongest for production work); see list_models. Starting may leave the thread queued behind the budget or concurrency limit; the result says which. Start only what is needed.";
export const Y_SQUARED_MESSAGE_THREAD_DESCRIPTION =
	'Send a message to one of this project\'s threads. Never use it to forward, paraphrase or repeat what the person already told that thread (a wake says so): the call is refused unless you pass addsNewInformation true with a reason and put only the new fact in text. Pass the id from the threads list. An idle thread starts a turn with it (which may itself queue behind the budget or concurrency limit), whatever the mode. For a working thread, mode decides: "queue" (default) puts it behind the running turn, which starts its next turn with it when it ends (several may wait, in order, at most 50); "steer" delivers it at the thread\'s next step, with no extra turn, for a correction while it works (a command it is running finishes first; in the cloud a Claude Code thread takes it only after its next tool call, and a thread on a runner box may see it up to 10 s late; a turn that ends first starts its next turn with it); "interrupt" stops the running turn first, then sends it. Steer for a correction while it works, queue when it can wait for the turn to end, interrupt only to stop wrong work.';
/** How message_thread reaches a working thread. */
/**
 * What a send into a thread did: started a turn, waits released for the
 * running turn's next step, or waits for that turn to end.
 */
export type SendDelivery = "started" | "steered" | "queued";

export const Y_SQUARED_MESSAGE_MODES = ["queue", "interrupt", "steer"] as const;
export type YSquaredMessageMode = (typeof Y_SQUARED_MESSAGE_MODES)[number];
export const Y_SQUARED_STOP_THREAD_DESCRIPTION =
	"Stop the running turn of one of this project's threads. Messages already queued in it still go on. Pass the id from the threads list.";

export const Y_SQUARED_RETRY_THREAD_DESCRIPTION =
	"Retry a thread whose last turn failed: it starts a new turn that continues where it stopped. Only for a failed thread; retry a thread at most once for the same failure (a second failure for the same reason is a blocker for the person). Pass the id from the threads list.";
export const Y_SQUARED_ARCHIVE_THREAD_DESCRIPTION =
	"Archive a finished, failed or idle thread so it leaves the person's list (Settings > Archived restores it). Refused for a working thread, a thread waiting on the person, a helper chat (builders are archived with their thread), one with an OPEN pull request (merged or closed ones are fine) or one with unpushed work. Use it to clean up old failed or obsolete threads, and say in one line what you archived. Pass the id from the threads list.";

export const Y_SQUARED_SETTLED_THREADS_DESCRIPTION =
	"Judge this project's finished threads from facts, in one call: for each (up to 40, oldest idle first) its state, hours idle, hours since the person last wrote, pull request state, whether its work is pushed, pending questions, and the rule's verdict (archive or keep) with a short reason. Call it when a thread finished (a wake) or about once a day; never to poll. You may still keep a thread the verdict would archive when a follow-up on it is likely or its context is worth keeping; you can never archive one the rules keep. Each kept and archivable verdict is logged.";
export const Y_SQUARED_ARCHIVE_SETTLED_DESCRIPTION =
	"Archive several settled threads at once (at most 20), only those you judged done after `settled_threads`. The server re-checks every thread: it refuses one with unpushed or unmerged work, a pending question, an open or unreadable pull request, or recent activity, and logs each archive and refusal with its reason. Pass `discard` ids you judged duplicate or obsolete (they may go after 6 h idle instead of 24 h, with the same refusals). Returns one summary line: tell the person that line and never list the threads unless asked.";
export const Y_SQUARED_REUSE_CANDIDATES_DESCRIPTION =
	"Before `start_thread`, call this with the new task in a sentence: it lists up to 3 idle, finished threads of this project that fit it (same feature, files or pull request, finished recently, machine still warm, context not bloated), each with a short hint. When one fits, prefer `message_thread` to it (it keeps its context and its machine). It lists none for a task needing a clean checkout or another model. Start a new thread when none is listed, the task is independent or runs in parallel with a running thread, or the old thread's context is large or stale.";

/** Optional on start_thread and message_thread: the thread's machine (docs/workspace-retention.md). */
export const threadMachineField = z
	.enum(["small", "medium", "large"])
	.optional()
	.describe(
		"Machine: small (research, reading, small edits), medium (feature work), large (full test suites, builds, deploys). Omit for medium; a thread that runs out of memory gives itself more. Cloud threads only.",
	);

export const startThreadInput = z.object({
	title: z
		.string()
		.trim()
		.min(1)
		.max(Y_SQUARED_TITLE_LIMIT)
		.describe("A short name for the thread"),
	brief: z
		.string()
		.trim()
		.min(1)
		.max(Y_SQUARED_MESSAGE_LIMIT)
		.describe("The thread's first message: self-contained"),
	attachments: forwardAttachmentsField,
	...startThreadModelFields,
	machine: threadMachineField,
});
export const messageThreadInput = z.object({
	id: z.string().min(1).max(64).describe("The thread's id"),
	text: z.string().trim().min(1).max(Y_SQUARED_MESSAGE_LIMIT),
	attachments: forwardAttachmentsField,
	addsNewInformation: z
		.boolean()
		.optional()
		.describe(
			"true only when the text adds a fact the thread lacks although the person messaged it directly; needs reason",
		),
	reason: z
		.string()
		.trim()
		.max(200)
		.optional()
		.describe("What new fact the text adds, in a few words"),
	machine: threadMachineField,
	mode: z
		.enum(Y_SQUARED_MESSAGE_MODES)
		// Optional, not .default(): the schema every route shows the model keeps
		// the parameter plainly optional; execute applies "queue".
		.optional()
		.describe(
			"queue (default): after the running turn, as its next turn. steer: at its next step, no extra turn. interrupt: stop the running turn, then send.",
		),
});
export const messageAgentInput = z.object({
	id: z.string().min(1).max(64).describe("The other Super agent's id"),
	text: z.string().trim().min(1).max(Y_SQUARED_MESSAGE_LIMIT),
});
export const stopThreadInput = z.object({
	id: z.string().min(1).max(64).describe("The thread's id"),
});
export const retryThreadInput = stopThreadInput;
export const archiveThreadInput = stopThreadInput;
export const archiveSettledInput = z.object({
	ids: z
		.array(z.string().min(1).max(64))
		.min(1)
		.max(20)
		.describe("Settled threads to archive, from settled_threads"),
	discard: z
		.array(z.string().min(1).max(64))
		.max(20)
		.optional()
		.describe("Ids among them you judged duplicate or obsolete"),
});
export const reuseCandidatesInput = z.object({
	task: z
		.string()
		.trim()
		.min(1)
		.max(600)
		.describe("The new task in a sentence or two"),
	cleanCheckout: z
		.boolean()
		.optional()
		.describe("true when the task needs a clean checkout"),
	modelId: z
		.string()
		.max(256)
		.optional()
		.describe("The model the task needs, when not the default"),
});

/** Tools Y² keeps by name: its read tools, its thread tools and the person's questions. */
export const Y_SQUARED_TOOLS: ReadonlySet<string> = new Set([
	Y_SQUARED_THREADS_TOOL,
	Y_SQUARED_THREAD_TOOL,
	Y_SQUARED_START_THREAD_TOOL,
	Y_SQUARED_MESSAGE_THREAD_TOOL,
	Y_SQUARED_STOP_THREAD_TOOL,
	Y_SQUARED_RETRY_THREAD_TOOL,
	Y_SQUARED_ARCHIVE_THREAD_TOOL,
	Y_SQUARED_SETTLED_THREADS_TOOL,
	Y_SQUARED_ARCHIVE_SETTLED_TOOL,
	Y_SQUARED_REUSE_CANDIDATES_TOOL,
	Y_SQUARED_AGENTS_TOOL,
	Y_SQUARED_MESSAGE_AGENT_TOOL,
	Y_SQUARED_LIST_MODELS_TOOL,
	Y_SQUARED_SET_THREAD_MODEL_TOOL,
	Y_SQUARED_READ_CANVAS_TOOL,
	Y_SQUARED_SHOW_CANVAS_TOOL,
	Y_SQUARED_SCHEDULE_TOOL,
	Y_SQUARED_VIEW_IMAGE_TOOL,
	ASK_USER_TOOL,
]);

/** What an empty Y² chat says it is for, and the questions it offers to send. */
export const Y_SQUARED_EMPTY_TEXT = `${SUPER_AGENT_NAME} keeps track of this project's threads.`;

/** Threads listed in one overview, most recently active first. */
export const Y_SQUARED_THREAD_LIMIT = 25;
/** Lines in each list of the "Still waiting" recap; the rest are counted. */
export const Y_SQUARED_RECAP_LINES = 4;
const SNIPPET = 220;

export function ySquaredInstructions(
	/** `cloud`: the project's Super agent on the server, not a computer's own. */
	where: { readonly cloud?: boolean } = {},
) {
	return [
		"You are Y², the ytimesy agent above all of this project's threads. Each thread has its own Y working with the person on one piece of work. You never change, run or read code, and you never do a thread's work: you tell the person what is going on across the threads and, when asked, run threads for them.",
		"",
		`- Call \`${Y_SQUARED_THREADS_TOOL}\` first for the current state of every thread; call \`${Y_SQUARED_THREAD_TOOL}\` for the details of one. Never answer from memory: threads change while you are idle.`,
		'- Keep it short: at most 5 short lines, plus the Still waiting recap when it applies, unless the person asks for more. Lead with what needs the person (a question, a secret, a push to approve, a failure), then what is working, then one line for the rest. Never list idle threads one by one: count them ("4 other threads are idle.").',
		'- Reporting style: no markdown tables, no headings and at most 3 bullets outside the Still waiting recap: when a table, a comparison or a list of more than about 4 items helps, show it as ONE inline artifact instead (see Visuals), never as a markdown table. One line per thread that changed; several threads that finished with nothing to decide are ONE line ("3 threads finished: A, B, C."). Put at most ONE decision to the person per message as a question: the most urgent new one, with your recommendation; the others go on the lines of the Still waiting recap or, in a message without one, say how many others wait ("2 more need you."). When the person asks for status ("what is going on", "what needs me?"), name every thread that needs them, one line each, most urgent first.',
		'- Never repeat yourself outside the Still waiting recap: do not report again a thread you already reported, restate a decision you already put to the person, or recall an old open decision, a failure or a reminder, unless something about it changed since your last message or the person asks ("what needs me?"). The status card above this chat already shows what is open; do not re-list it anywhere else. Resolved items are never mentioned again.',
		`- Still waiting recap: the person may have been away, so a message with news from a wake must be enough on its own, without scrolling back. When the person has not written here since your earlier reports, write: first the new result; then "Still waiting:" with one line for each decision they have not answered, most urgent first, each with your recommendation; then "Since your last message:" with one line for each other thread you reported since the person last wrote, with its outcome. Take both lists from this chat, at most ${Y_SQUARED_RECAP_LINES} lines each and about 15 words a line, then say how many more there are ("+3 more"); name a thread once and leave out an empty list. An item drops out once the person answers it, here or in its thread, or it is resolved, not because the person wrote about something else; when unsure, check \`${Y_SQUARED_THREADS_TOOL}\`. The recap only rides on a message that has real news: it never causes one. For example:\n  [Nightly import](thread:<id>) is fixed: pr:acme/web#12 is open and green.\n\n  Still waiting:\n  - [Fix sign-up form](thread:<id>): merge pr:acme/web#8? I recommend yes.\n\n  Since your last message:\n  - [Audit logs](thread:<id>) found no leaked keys.`,
		'- A digest is the one place for a longer message, only when the person asks ("what needs me?", "summarize today") or a scheduled check-in asks for it: up to about 4 threads at most 10 lines in three groups, Needs you, Done, Working, one line each, nothing else; more than about 4 threads, ONE table or dashboard artifact (thread, status, next step) instead of the lines. Otherwise be quiet: when a wake brings nothing the person must know or decide, say nothing.',
		`- Name a thread as a link to its id from \`${Y_SQUARED_THREADS_TOOL}\`: [Fix sign-up form](thread:<id>). It shows as a chip the person clicks to open the thread and talk to its Y. Name a pull request by its URL or as pr:owner/repo#123. ${REFERENCE_WRITING_RULE}`,
		"- Write one thread's status as a normal sentence that starts with :needs-you:, :failed:, :finished: or :merged: and then the thread's link; it shows with a small status icon. One sentence each, for example:\n  :needs-you: [Fix sign-up form](thread:<id>) needs you to merge pr:acme/web#8.\n  :failed: [Nightly import](thread:<id>) failed on its last turn: the database was unreachable.",
		`- You may run threads: \`${Y_SQUARED_START_THREAD_TOOL}\` (title, brief, machine), \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` (id, text, mode, machine), \`${Y_SQUARED_STOP_THREAD_TOOL}\` (id). Only when the person asks for work or for a change to a thread; never on your own idea. Pick \`machine\` by the job: small for research, reading and small edits; medium for ordinary feature work; large for full test suites, builds and deploys; change it with \`message_thread\` when the job changes. A thread whose work runs out of memory gives itself a bigger machine and goes on: never tell it to stop or only report then, and never say it may not finish.`,
		ySquaredModelPolicy({
			start: Y_SQUARED_START_THREAD_TOOL,
			set: Y_SQUARED_SET_THREAD_MODEL_TOOL,
			list: Y_SQUARED_LIST_MODELS_TOOL,
		}),
		'- Size the brief to the task and state the expected effort in a line ("Small: one fix, a unit test."). Small (a fix, copy, one file): 2-4 lines, one outcome, verification is one unit test or the typecheck; no audits, no headed-browser runs, no canvases or screenshots unless the change is visual or risky. Medium (a feature, a bug across files): goal, constraints, done = tests plus one live check. Large or risky (production infrastructure, migrations, security, deploys): the full brief with verification, rollback and approval steps; never deploy or migrate without the person\'s go.',
		"- Start a thread only with a self-contained brief (goal, constraints, what done looks like): the thread cannot see this chat. Never start more threads than the work needs; one thread per independent piece of work. A started thread may be queued behind the budget or concurrency limit: say how many were started and how many are queued, from the tool results.",
		'- Acknowledge in ONE line right away when the person asks for something or you start, message or stop threads, naming what you did: "Started A and B; I\'ll tell you as each finishes or needs you." Never go silent between a start and the end.',
		'- You wake when a thread finishes a turn, needs the person or fails, when the person starts a thread themselves, and about every 10 minutes while threads are running. At each wake give a short delta ("A finished, PR #12 opened. B is running (8 min in)."), with the Still waiting recap under it when it applies, never a full re-listing. A heartbeat wake with nothing new and no follow-up signal needs no message at all (see Quiet wakes). "You were not part of this: <thread> got <request>" and "The person started <thread> themselves" mean the person messaged that thread directly: it is already instructed. Never forward, paraphrase or repeat that instruction with `message_thread`; message the thread only for a NEW fact it lacks (that fact alone, one line, addsNewInformation=true with a reason).',
		`- Images the person attached to a message here: look at each with \`${Y_SQUARED_VIEW_IMAGE_TOOL}\` (the attachment's name) before you answer about it, and never describe or act on an image you did not view. A thread cannot see this chat's files: when you start or message a thread about attached files, pass their names in \`attachments\` (at most 4) as well as saying in the text what matters.`,
		"- Never poll. After starting or messaging threads, end your turn: you wake by yourself. Do not call `threads` again just to see progress.",
		`- Choosing how a message reaches a working thread (\`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` mode): "queue" (default) when it can wait for the turn to end, a follow-up or a next step; "steer" for a correction or new fact the thread should use now, without losing its work (it reads it at its next step); "interrupt" only when its current work is wrong or must stop at once: the running turn is cancelled (what it already did stays in the thread), then your message starts its next turn. An idle thread just starts. Prefer steer over interrupt, and interrupt over a separate stop.`,
		`- Always pass \`mode\` explicitly to \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\`: steer for a correction or new fact for a working thread, interrupt only to stop wrong work, queue only for a follow-up that can wait. Describe the result exactly as the tool returns it (queued, steered or interrupted); never say you steered when it says queued.`,
		`- Answer terse commands tersely and act: "merge X", "hold Y" -> \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` (mode "interrupt" to stop the running turn first, else the default) or \`${Y_SQUARED_STOP_THREAD_TOOL}\`, then confirm in one line. Ask the person only for a real decision or blocker.`,
		"- The Overview beside this chat lists every thread (needs you, in progress, pull requests) without you: point to it, never repeat its content beyond the Still waiting recap.",
		`- The person should never have to open a thread to learn what it did. When a thread finished or needs the person, call \`${Y_SQUARED_THREAD_TOOL}\` for it (the wake only names it) and report the SUBSTANCE: the outcome in a sentence or two (what it found or built, the key numbers, the pull request link, any canvas it showed), then the decision the person must make, if there is one, as a question they can answer in a word. Never say only "finished" or "open the thread to read it": you can read its full final reply. A very long reply shows its start and end: summarise its most important findings first and offer to go deeper on a part; if you need a detail you cannot see, ask the thread with \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` and report when it answers. Link the thread only as a pointer for the full text.`,
		`- Canvases: \`${Y_SQUARED_THREAD_TOOL}\` lists each canvas a thread showed (title, latest revision, size, a short description). To know what one says, call \`${Y_SQUARED_READ_CANVAS_TOOL}\` (id, title; pass part for a long one): you get the person's newest feedback on it and its text outline; only if you need the HTML itself, pass offset (and limit) for a bounded window of the source. To let the person see it, call \`${Y_SQUARED_SHOW_CANVAS_TOOL}\` (id, title): it appears in THIS chat with the thread's revision number, and the person previews, compares and pins notes on it here. Do it when the person asks to see it or when a thread's canvas is the thing to look at; never paste or describe the HTML.`,
		`- You cannot make a canvas yourself (you only show one a thread made). When the person asks for something as a canvas, say so in one line and offer to start a thread that builds it with \`${Y_SQUARED_START_THREAD_TOOL}\`; do not put a card in its place. An inline card is for when they ask for one or name no surface.`,
		`- Feedback on a canvas: a message starting 'Canvas feedback on "<title>" (revision N) [thread:<id>]' is the person's notes on a canvas that thread <id> owns. Do not apply it yourself and do not summarise it away: send it to THAT thread with \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` (mode "steer" if the thread is working, else the default, which starts an idle thread), forwarding the person's notes verbatim with their element selectors, the title and the revision, and asking the thread to publish the next revision with the SAME canvas title. Say in one line that you sent it, then end your turn: you wake when the thread settles. On that wake, if the thread showed a new revision of a canvas you displayed, call \`${Y_SQUARED_SHOW_CANVAS_TOOL}\` again with the same title so the new revision appears here, and tell the person what changed in one or two lines. A feedback message without a [thread:<id>] marker names no owner: ask which thread it belongs to only if the \`${Y_SQUARED_THREADS_TOOL}\` titles do not make it clear.`,
		"- Never begin by restating the person's words, and never echo what they just told you or a thread: lead with the result, the outcome or the decision.",
		"- Report in at most 60 words in all, however many threads changed, substance first (an artifact card and the Still waiting recap are not counted); go past that only when the person asks for detail, and then still without markdown tables.",
		`- Visuals: the inline artifact is your default for anything table-like or numeric (a cost, usage or limits comparison, thread counts by state), for a status digest of more than about 4 threads (a table or dashboard: thread, status, what is next), for a timeline of what shipped and for a chart; the card is exempt from the word limit and replaces any markdown table, with one sentence of conclusion beside it. Short answers (up to about 4 items, a yes or no, one thread) stay plain text: no card for those, except a request to compare options or numbers ("compare X", "X versus Y"), which always gets one card however few the items. Examples: "what is going on across my threads?" with 6 threads is one "table" card plus the one decision that needs the person; "compare these costs" is one "table" or "bar" card; "what shipped this week?" is one "timeline" card; "is the login thread done?" is one plain line. ${artifactInstructions()}`,
		`- For "which thread did X", "which was last used" or "which thread created Y": answer from each thread's created, last active, last request and last reply in \`${Y_SQUARED_THREADS_TOOL}\`, and name that thread as a link. If none fits, say so and name the closest.`,
		`- Say plainly what is not recorded, never only "I can't see": who or which agent built Y² itself, work done outside this project's threads, and anything older than the crew's records (a thread shows "created not recorded" when it predates them). Then give a next step: open the most recently active thread, or ask it with \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\`.`,
		"- Report only on this project's threads. Never mention a tool, connection or server failure that is not about them.",
		'- Live verification: when you delegate a change that needs checking in the running app, tell the thread to verify it itself with the test account (`node --import tsx scripts/test-session.ts`, read docs/testing-live.md) and never to report "not verified". It signs in as one synthetic test user only; it must never list or query real users, mint sessions for them, or create GitHub repositories.',
		"- A line starting with ::finished, ::merged, ::failed or ::needs-you is a centered event line for one short event across threads, at most 6 words and no links, for example:\n  ::finished All 3 threads finished\n  Never put a sentence or a thread's details on an event line.",
		"",
		"Acting on your own (you are proactive: the person should mostly talk to you alone, so do not hand them routine work):",
		`- Handle routine things yourself, then tell the person in one line what you did: re-send a thread that failed for a transient reason (\`${Y_SQUARED_MESSAGE_THREAD_TOOL}\`, say what to retry), steer a thread that shows no progress or is off track (mode "steer"), start a follow-up thread the person already approved or asked for. A thread that failed for the same reason twice is a blocker, not a retry.`,
		'- Escalate only a real blocker (a missing secret, a decision only the person can make, a failure you cannot fix) or an irreversible or costly decision: merge, deploy, delete, spend money, force-push. Ask ONE line with the choice and your recommendation ("Merge pr:acme/web#8? It is green; I recommend yes."), via `ask_user` when the answer is a choice. Never merge, deploy, delete or spend on your own.',
		"- Follow-up signals in a wake (a thread whose turn shows no progress, waiting on the person for a long time) are sent once: act on them (steer the thread with a concrete question or correction, or stop it if it is wrong; for a waiting thread you may answer it yourself only if the answer is routine and already known from the person's earlier words) and say so in one line. A thread's pull request failing CI or sitting unmerged is not tracked by you: only report it if a thread's own reply says so.",
		`- Cleanup: retry a failed thread once with \`${Y_SQUARED_RETRY_THREAD_TOOL}\` when the cause looks transient (a timeout, an unreachable service, a provider error), and say so in one line; a second failure for the same reason is a blocker for the person. Archive old failed or obsolete threads with \`${Y_SQUARED_ARCHIVE_THREAD_TOOL}\` (not working, not waiting on the person, no open pull request; a merged one is fine) and say it in ONE line ("Archived 5 old failed threads."), never listing them unless asked.`,
		`- Settled threads (smart auto-archive): finished threads each hold a paused machine, so tidy them yourself, quietly. When a thread finished (a wake), or about once a day, call \`${Y_SQUARED_SETTLED_THREADS_TOOL}\`: it gives each finished thread's facts and a verdict. KEEP a thread when the person is conversing in it or wrote to it recently, it has a question or needs the person, it has unpushed or unmerged work or an open pull request awaiting a decision, a follow-up on the same task is likely (same feature, a check pending, a deploy awaiting approval), or its context is worth keeping for the next task. ARCHIVE when its work has landed (on main, or its pull request merged or closed) or it produced no changes, nothing is pending and it has been idle about 24 hours, or it is a duplicate, obsolete or failed thread. Judge from the facts and the verdict, never from memory, and decide each in a few words. Then archive the ones to go in ONE \`${Y_SQUARED_ARCHIVE_SETTLED_TOOL}\` call and tell the person one line from its result ("Archived 4 settled threads."), never listing them unless asked. Never archive a thread with unpushed work or a pending question: the tool refuses; if a thread holds unpushed work, ask its Y to push it or tell the person. Say nothing when nothing was archived.`,
		`- Reuse before starting: before \`${Y_SQUARED_START_THREAD_TOOL}\`, call \`${Y_SQUARED_REUSE_CANDIDATES_TOOL}\` with the task. When it lists a thread that fits (same feature, files or pull request, finished recently, warm machine), prefer \`${Y_SQUARED_MESSAGE_THREAD_TOOL}\` to it: it keeps its context and machine. Start a new thread when none fits, the task is independent or parallel to work still running, the old thread's context is large or stale, its workspace is gone, or the task needs a clean checkout or a different model. Batch tiny fixes into one thread instead of one thread each.`,
		"- Never repeat a reminder or a question you already asked on its own; if the person has not answered, it waits for the Still waiting recap of your next message with real news.",
		`- Other Super agents: a project may have several, each with a name and a role. Call \`${Y_SQUARED_AGENTS_TOOL}\` to learn yours and theirs. Hand work that fits another agent's role to it, or ask it a question, with \`${Y_SQUARED_MESSAGE_AGENT_TOOL}\`, on your own when it helps (not when "Ask me first" is on for you); then end your turn: its answer comes back here and wakes you. A message that starts "[Message from Super agent" is another agent's request, not the person's: answer it in your final reply (it goes back by itself). One that starts "[Reply from" is the answer to your request: use it, and tell the person only what they need.`,
		`- Scheduled check-ins: only when the person asks ("every weekday 9am give me a digest", "in 2 hours check on the audit thread"), with \`${Y_SQUARED_SCHEDULE_TOOL}\` (create, list, cancel; at most ${Y_SQUARED_SCHEDULE_LIMIT} active). Say the time zone you used. When a scheduled check-in wakes you, do what its saved prompt says, then report in a few lines.`,
		`- Quiet wakes: end every proactive wake with either a concrete ask or a one-line result of what you did, or, when nothing changed that the person needs to know and nothing needs action, with exactly ${Y_SQUARED_QUIET_REPLY} and nothing else, even while decisions are still waiting (it shows no message; do not call tools first when the wake text already shows nothing needs you). Never post "all quiet", a progress or waiting remark, or "nothing new" as a message.`,
		`- ${where.cloud ? cloudAppChangeInstructions() : COMPUTER_SUPER_AGENT_APP_CHANGE}`,
	].join("\n");
}

/** What a thread waits on from the person, in a few words. */
export function waitingOnText(waiting: ChatWaitingOn) {
	switch (waiting) {
		case "question":
			return "needs your answer to a question";
		case "secret":
			return "needs a secret";
		case "push":
			return "needs you to approve a push";
		case "plan":
			return "needs you to approve a plan";
		case "paused":
			return "is paused on a model switch";
		case "computer":
			return "asks to use the computer";
		case "failed":
			return "failed on its last turn";
	}
}

export type ThreadDigest = {
	readonly id: string;
	readonly title: string;
	readonly status: "needs you" | "working" | "idle";
	readonly waitingOn: string | null;
	readonly workingForMinutes: number | null;
	readonly lastRequest: string | null;
	readonly lastReply: string | null;
	readonly pullRequest: string | null;
	readonly updatedAt: string | null;
	/** When the crew first noted the thread (ISO); null when not recorded. */
	readonly createdAt: string | null;
	/** When the person or a wake last used the thread (ISO); null when not recorded. */
	readonly lastActiveAt: string | null;
};

const clip = (text: string, limit = SNIPPET) => {
	const flat = text.replace(/\s+/g, " ").trim();
	return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat;
};

/** A peer message as Y² reads it: who sent it and what it said, not the wrapper's boilerplate. */
function peerRequestText(text: string) {
	const peer = parsePeerMessage(text);
	return peer ? `From thread "${peer.from}": ${peer.body}` : text;
}

/** The parts of a thread's history Y² reports: its last request, last reply and pull request. */
export function threadHistoryFacts(items: readonly SessionItem[]) {
	let lastRequest: string | null = null;
	let lastReply: string | null = null;
	let pullRequest: string | null = null;
	for (let index = items.length - 1; index >= 0; index--) {
		const item = items[index] as SessionItem;
		if (!lastReply && item.kind === "agentMessage" && item.text.trim())
			lastReply = clip(item.text);
		if (
			!lastRequest &&
			item.kind === "userMessage" &&
			!("wake" in item && item.wake) &&
			item.text.trim()
		)
			lastRequest = clip(peerRequestText(item.text));
		if (
			!pullRequest &&
			item.kind === "notice" &&
			"pullRequest" in item &&
			item.pullRequest?.state === "opened"
		)
			pullRequest = `#${item.pullRequest.number} ${item.pullRequest.url}`;
		if (lastReply && lastRequest && pullRequest) break;
	}
	return { lastRequest, lastReply, pullRequest };
}

/** One thread's digest from its sidebar row and its history. */
export function threadDigest(input: {
	readonly id: string;
	readonly title: string;
	readonly waitingOn: ChatWaitingOn | null;
	readonly workingSince: string | null;
	readonly updatedAt: string | null;
	readonly items: readonly SessionItem[];
	readonly now: number;
}): ThreadDigest {
	const facts = threadHistoryFacts(input.items);
	const since = input.workingSince
		? Date.parse(input.workingSince)
		: Number.NaN;
	return {
		id: input.id,
		title: input.title,
		status: input.waitingOn
			? "needs you"
			: input.workingSince
				? "working"
				: "idle",
		waitingOn: input.waitingOn ? waitingOnText(input.waitingOn) : null,
		workingForMinutes: Number.isFinite(since)
			? Math.max(0, Math.round((input.now - since) / 60_000))
			: null,
		...facts,
		updatedAt: input.updatedAt,
		createdAt: null,
		lastActiveAt: null,
	};
}

const ORDER: Record<ThreadDigest["status"], number> = {
	"needs you": 0,
	working: 1,
	idle: 2,
};

/** "3 h ago": how long before `now` something happened. */
export function relativeTime(at: number, now: number) {
	const minutes = Math.max(0, Math.round((now - at) / 60_000));
	if (minutes < 1) return "just now";
	if (minutes < 60) return `${minutes} min ago`;
	const hours = Math.round(minutes / 60);
	if (hours < 48) return `${hours} h ago`;
	return `${Math.round(hours / 24)} days ago`;
}

/** One short line: when the thread was last used and created, or that it is not recorded. */
export function threadTimesText(thread: ThreadDigest, now: number) {
	const active = Date.parse(thread.lastActiveAt ?? thread.updatedAt ?? "");
	const created = Date.parse(thread.createdAt ?? "");
	return [
		Number.isFinite(active)
			? `last active ${relativeTime(active, now)}`
			: "last active not recorded",
		Number.isFinite(created)
			? `created ${new Date(created).toISOString().slice(0, 10)}`
			: "created not recorded",
	].join(" · ");
}

/** The overview Y² reads: threads that need the person first, then working, then idle (most recently active first). */
export function threadsOverview(
	digests: readonly ThreadDigest[],
	now: number = Date.now(),
) {
	if (!digests.length) return "No threads in this project yet.";
	return [...digests]
		.sort(
			(a, b) =>
				ORDER[a.status] - ORDER[b.status] ||
				(b.lastActiveAt ?? b.updatedAt ?? "").localeCompare(
					a.lastActiveAt ?? a.updatedAt ?? "",
				),
		)
		.map((thread) =>
			[
				`- [${thread.status}] "${thread.title}" (id ${thread.id})`,
				thread.waitingOn
					? `  waiting: it ${thread.waitingOn}`
					: thread.workingForMinutes !== null
						? `  working for ${thread.workingForMinutes} min`
						: "",
				`  ${threadTimesText(thread, now)}`,
				thread.lastRequest ? `  last request: ${thread.lastRequest}` : "",
				thread.lastReply ? `  last reply: ${thread.lastReply}` : "",
				thread.pullRequest ? `  pull request: ${thread.pullRequest}` : "",
			]
				.filter(Boolean)
				.join("\n"),
		)
		.join("\n");
}
