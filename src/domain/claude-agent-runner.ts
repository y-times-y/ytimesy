import { CLAUDE_BOX_TOOLS_ACTIVE } from "./claude-box-tools";
import { CLAUDE_FEED_SENDER_SOURCE } from "./claude-feed-sender";

/**
 * The Node program that runs one Claude Code run through the Claude Agent
 * SDK on the chat's VM (argv: SDK module path, inputs directory, cwd). It
 * reads its inputs from files the runner wrote (options.json, mcp.json,
 * system, prompt), takes its credentials from the environment, and prints
 * each SDK message as one JSON line: the same messages as Claude Code's
 * stream-json output, so src/domain/claude-code-stream.ts reads either.
 * Claude Code's stderr goes to stderr, where failures are classified.
 * Exits 0 once a result message was printed, 1 otherwise.
 *
 * After each tool call, and before the run would end, its hooks ask ytimesy
 * (the MCP server's address, a method no tool list shows) for messages the
 * user sent meanwhile: Send on a queued message reaches the model at its
 * next step, not after the turn. Any failure reads as none. While its feed
 * is connected to an object that says what is waiting, the hook after a
 * tool call asks only when there is a sent message it has not fetched
 * (claude-feed-sender.ts): no request, and no woken object, otherwise. The
 * hook before stopping always asks (once a run, and nothing may be lost).
 *
 * When options.json names a feed (YTIMESY_CLAUDE_FEED), it also pushes each
 * line to the chat's object over a WebSocket (claude-feed-sender.ts), where
 * Node has one; stdout is written first and stays complete either way.
 *
 * When options.json says openStream (nothing sets it yet), the prompt is an
 * open stream of messages: a message sent while Claude Code writes, with no
 * tool open, is fetched at once and handed over with priority "now", which
 * cuts the model call. Claude Code then prints a result for the cut call and
 * goes on: such a result (one with a handed-over message still unread) is not
 * the run's end and is not printed. Its usage is added to the final result's:
 * it counts the calls finished before the cut, and never the cut call itself,
 * whose input is known from its first partial message (not printed either) and
 * whose output, never reported, is estimated from what it wrote. One fetch
 * runs at a time, so the hooks and the stream never both get a message.
 *
 * When options.json names box tools (a runner box run with
 * YTIMESY_CLAUDE_BOX_TOOLS, claude-box-tools.ts), it imports that module,
 * which reads and deletes the run's grant file and serves ytimesy's tools on
 * 127.0.0.1: the lean workspace tools run there against the chat's VM, the
 * rest go on to the edge. Claude Code's "ytimesy" server is then that local
 * one; the inbox, the feed and the forwarded calls keep the edge's address.
 * It writes the served tools' names to box-tools-active for the step. If
 * they do not start, every tool stays on the edge, as without them.
 */
const SOURCE = `import { randomUUID } from "node:crypto";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
${CLAUDE_FEED_SENDER_SOURCE}
const [sdkModule, inputs, cwd] = process.argv.slice(2);
const { query } = await import(sdkModule);
const read = (name) => readFileSync(inputs + "/" + name, "utf8");
const settings = JSON.parse(read("options.json"));
const { mcpServers } = JSON.parse(read("mcp.json"));
const options = {
	cwd,
	model: settings.model,
	permissionMode: "bypassPermissions",
	allowDangerouslySkipPermissions: true,
	mcpServers,
	strictMcpConfig: true,
	disallowedTools: settings.disallowedTools,
	// Without display "summarized" the API sends thinking blocks with their text omitted (only a signature), so the chat shows no reasoning.
	thinking: { type: "adaptive", display: "summarized" },
	systemPrompt: { type: "preset", preset: "claude_code", append: read("system") },
	stderr: (data) => process.stderr.write(data),
};
if (Array.isArray(settings.builtInTools)) options.tools = settings.builtInTools;
if (settings.resume) options.resume = settings.resume;
if (settings.effort) options.effort = settings.effort;
// The SDK writes it after the result line; the loop below reads to the end.
if (settings.promptSuggestions) options.promptSuggestions = true;
const inboxServer = mcpServers?.ytimesy;
let boxTools = null;
if (settings.boxTools?.module && inboxServer?.url) {
	try {
		const { startBoxTools } = await import(settings.boxTools.module);
		boxTools = await startBoxTools({
			configPath: inputs + "/" + settings.boxTools.config,
			edge: { url: inboxServer.url, headers: inboxServer.headers ?? {} },
		});
		options.mcpServers = { ...mcpServers, ytimesy: { type: "http", url: boxTools.url, headers: boxTools.headers } };
		writeFileSync(inputs + "/${CLAUDE_BOX_TOOLS_ACTIVE}", JSON.stringify(boxTools.local), { mode: 0o600 });
	} catch (error) {
		boxTools = null;
		process.stderr.write("ytimesy box tools did not start; the edge serves them: " + String(error?.message ?? error).slice(0, 300) + "\\n");
	}
	// The grant file is never left behind, whether the module read it or not.
	try { rmSync(inputs + "/" + settings.boxTools.config, { force: true }); } catch {}
}
const askInbox = async () => {
	if (!inboxServer?.url) return "";
	try {
		const response = await fetch(inboxServer.url, {
			method: "POST",
			headers: { ...inboxServer.headers, "content-type": "application/json", accept: "application/json" },
			body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ytimesy/inbox" }),
			signal: AbortSignal.timeout(170000),
		});
		const reply = await response.json();
		return typeof reply?.result?.text === "string" ? reply.result.text : "";
	} catch {
		return "";
	}
};
let fetching = Promise.resolve("");
/** One at a time: a second asker starts after the first one's answer, so no message is given out twice. */
const inbox = (skip) => {
	const next = fetching.then(() => (skip?.() ? "" : askInbox()));
	fetching = next;
	return next;
};
let feed = null;
/** After a tool call: what was sent meanwhile, asked over HTTP only when the feed cannot rule it out. */
const inboxAfterTool = async () => {
	let due = null;
	// Asked again once it is this one's turn: the stream may have fetched it meanwhile.
	const text = await inbox(() => (due = feed ? feed.inboxDue() : null) === "");
	// A key is fetched once something came back; an empty answer asks again next time.
	if (due !== null && text) feed.inboxFetched(due);
	return text;
};
options.hooks = {
	PostToolUse: [{ timeout: 180, hooks: [async () => {
		const text = await inboxAfterTool();
		return text ? { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: text } } : {};
	}] }],
	Stop: [{ timeout: 180, hooks: [async () => {
		const text = await inbox();
		return text ? { decision: "block", reason: text } : {};
	}] }],
};
const write = (line) =>
	new Promise((resolve) => (process.stdout.write(line) ? resolve() : process.stdout.once("drain", resolve)));
const feedGrant = /^Bearer\\s+(\\S+)$/i.exec(inboxServer?.headers?.Authorization ?? "")?.[1];
feed = settings.feed?.url && feedGrant && typeof WebSocket === "function"
	? createFeed({ url: settings.feed.url, turnId: settings.feed.turnId, run: settings.feed.run, grant: feedGrant, onInbox: () => void stream?.sent() })
	: null;
/** The run's input as an open stream: the prompt, then what is sent while Claude Code writes. */
const openStream = (prompt) => {
	const queue = [{ type: "user", message: { role: "user", content: prompt }, parent_tool_use_id: null, session_id: "" }];
	const tools = new Set();
	// Handed over and not yet read by Claude Code (it replays a message as it reads it).
	const unread = new Set();
	let started = false;
	let ended = false;
	let wake = () => {};
	// What results that are not printed used, and the model call being written.
	const dropped = [];
	let call = null;
	const count = (message) => {
		if (message.parent_tool_use_id) return;
		const event = message.event;
		if (event?.type === "message_start") call = { usage: event.message?.usage ?? {}, characters: 0 };
		else if (event?.type === "content_block_delta" && call)
			call.characters += (event.delta?.text ?? event.delta?.thinking ?? event.delta?.partial_json ?? "").length;
		// A finished call has a stop reason, and its run's result counts it. A cut one has none.
		else if (event?.type === "message_delta" && event.delta?.stop_reason) call = null;
	};
	const withUsage = (message) => {
		if (call) dropped.push({ ...call.usage, output_tokens: Math.max(call.usage.output_tokens ?? 0, Math.ceil(call.characters / 4)) });
		call = null;
		if (unread.size) {
			if (message.usage) dropped.push(message.usage);
			return;
		}
		if (!dropped.length) return;
		const usage = { ...message.usage };
		for (const key of ["input_tokens", "cache_read_input_tokens", "cache_creation_input_tokens", "output_tokens"])
			usage[key] = dropped.reduce((sum, used) => sum + (used[key] ?? 0), usage[key] ?? 0);
		message.usage = usage;
	};
	const busy = () => ended || !started || tools.size > 0;
	const sent = async () => {
		let due = null;
		const text = await inbox(() => busy() || !(due = feed?.inboxDue()));
		if (!text) return;
		feed.inboxFetched(due);
		const uuid = randomUUID();
		unread.add(uuid);
		queue.push({ type: "user", message: { role: "user", content: text }, parent_tool_use_id: null, session_id: "", uuid, priority: "now" });
		wake();
	};
	return {
		sent,
		messages: (async function* () {
			for (;;) {
				while (queue.length) yield queue.shift();
				if (ended) return;
				await new Promise((resolve) => (wake = resolve));
			}
		})(),
		/** Whether the message is the run's own output: not a replay, a partial message or a cut call's result. */
		async shows(message) {
			if (message.type === "stream_event") {
				count(message);
				return false;
			}
			if (message.type === "user" && message.isReplay) {
				unread.delete(message.uuid);
				return false;
			}
			if (message.type === "system" && message.subtype === "init") {
				started = true;
				void sent();
			}
			if (!message.parent_tool_use_id && Array.isArray(message.message?.content)) {
				const open = tools.size;
				for (const block of message.message.content) {
					if (block?.type === "tool_use") tools.add(block.id);
					if (block?.type === "tool_result") tools.delete(block.tool_use_id);
				}
				// A failed tool has no hook after it: what was sent meanwhile goes in here.
				if (open && !tools.size) void sent();
			}
			if (message.type !== "result") return true;
			tools.clear();
			// A message being fetched now must still be read.
			for (let last; last !== fetching; ) await (last = fetching);
			withUsage(message);
			if (unread.size) return false;
			ended = true;
			wake();
			return true;
		},
	};
};
const stream = settings.openStream ? openStream(read("prompt")) : null;
if (stream) {
	options.extraArgs = { "replay-user-messages": null };
	options.includePartialMessages = true;
}
let finished = false;
let failed = false;
try {
	for await (const message of query({ prompt: stream ? stream.messages : read("prompt"), options })) {
		if (message.type === "system" && message.subtype === "init" && /^[a-f0-9-]{36}$/i.test(message.session_id ?? ""))
			writeFileSync(inputs + "/active-session", message.session_id, { mode: 0o600 });
		if (stream && !(await stream.shows(message))) continue;
		const line = JSON.stringify(message);
		await write(line + "\\n");
		feed?.push(line, message);
		if (message.type === "result") finished = true;
	}
} catch (error) {
	// Written before the feed's goodbye (which can take seconds): the step
	// classifies the run's failure from this text.
	process.stderr.write(String(error?.stack ?? error) + "\\n");
	failed = true;
}
process.exitCode = finished && !failed ? 0 : 1;
await feed?.finish(process.exitCode);
await boxTools?.close().catch(() => {});
`;

/**
 * What is written to the VM: without comments and indentation, so a run's
 * inputs still fit one command (a second one costs every run a round trip).
 */
export const CLAUDE_AGENT_RUNNER_SCRIPT = SOURCE.replace(
	/^\s*\/\*\*[\s\S]*?\*\/\n|^\s*\/\/.*\n|^\t+/gm,
	"",
);
