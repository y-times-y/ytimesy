import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_SIGNED_OUT_FILE,
	type Desktop,
	journey,
	type ModelRequest,
} from "../harness";

const context = inject("e2e");

// The owner's bug (2026-12-14): a project's Super agent on this computer, on
// the Claude Code login, called list_models and got "No model is connected for
// this person", and retry_thread said "Threads cannot be run here", so a
// thread that failed on its last turn could not be retried. The computer runs
// threads fine: the Super agent's tools must list the models it really runs
// and retry and start threads on them, and when nothing can run, say why.

const WAKE = "Something changed in this project's threads.";
const isWake = (request: ModelRequest) => request.lastUser.includes(WAKE);
/** The thread's first message: the scripted model refuses it once, so its turn fails. */
const FAILING = "Deploy the preview";
const RETRY_TEXT = "Your last turn failed. Retry it";

/** A model request the journey waits for (up to `ms`), or a failure naming what came instead. */
async function requestWhere(
	app: Desktop,
	what: string,
	match: (request: ModelRequest) => boolean,
	ms = 90_000,
) {
	const end = Date.now() + ms;
	for (;;) {
		const found = app.model.requests.find(match);
		if (found) return found;
		if (Date.now() > end)
			throw new Error(
				`No model request ${what}. Requests: ${JSON.stringify(
					app.model.requests.map((r) => ({
						lastUser: r.lastUser.slice(-160),
						toolsSince: r.toolsSince,
						lastToolResult: r.lastToolResult.slice(0, 300),
					})),
				)}`,
			);
		await delay(500);
	}
}

/** Waits until the store lists the chat in one of these states; returns the last state read. */
async function settles(
	app: Desktop,
	chatId: string,
	states: readonly string[],
	ms = 90_000,
) {
	const end = Date.now() + ms;
	let state = "";
	while (Date.now() < end) {
		state = (await app.chats()).find((chat) => chat.id === chatId)?.state ?? "";
		if (states.includes(state)) return state;
		await delay(500);
	}
	return state;
}

/** No error toast and no uncaught page error after the page loaded. */
async function noProblems(app: Desktop) {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts, "error toasts").toEqual([]);
	expect(pageErrors, "page errors").toEqual([]);
}

/** Only the Claude Code login: the profile's API key is taken off this computer. */
async function claudeCodeOnly(app: Desktop) {
	await app.c.eval(
		"window.ytimesyDesktop.local.setModelKey('anthropic', null)",
	);
	await delay(1500);
}

/**
 * A project on this computer with a thread that failed on its last turn (the
 * scripted model refuses its first request), on the Claude Code login.
 */
async function failedThread(app: Desktop, source = "claude-code") {
	const project = await app.addProjectFromFolder();
	const thread = await app.startChat(FAILING, {
		folder: "shop-app",
		source,
	});
	const state = await settles(app, thread.chatId, ["failed", "idle"]);
	expect(state, "the thread failed on its last turn").toBe("failed");
	return { project, threadId: thread.chatId };
}

/** The person asks the project's Super agent (on Claude Code, or the given login) for something; its script answers. */
async function askSuperAgent(
	app: Desktop,
	projectId: string,
	text: string,
	source = "claude-code",
) {
	// A new project's Super agent is made a moment after the project: wait for
	// its row (a click before then opens whatever chat is nearest), then check
	// the chat that opened is the project's Super agent.
	const end = Date.now() + 60_000;
	for (;;) {
		const rows = await app.superAgentRows();
		if (rows.some((row) => row.projectId === projectId && !row.pending)) break;
		if (Date.now() > end)
			throw new Error(
				`No ready Super agent row for ${projectId}: ${JSON.stringify(rows)}`,
			);
		await delay(500);
	}
	const path = await app.openSuperAgent(projectId);
	const y2 = (await app.projects()).find(
		(project) => project.id === projectId,
	)?.y2ChatId;
	expect(path, "the open chat is the project's Super agent").toBe(
		`/thread/${y2}`,
	);
	await app.pickModel(0, source);
	await app.send(text);
}

/** Only the Codex CLI login: the profile's key goes, and the app takes the CLI's login into use by itself. */
async function codexCliOnly(app: Desktop) {
	await app.c.eval(
		"window.ytimesyDesktop.local.setModelKey('anthropic', null)",
	);
	const end = Date.now() + 60_000;
	let providers: string[] = [];
	while (Date.now() < end) {
		providers =
			(
				await app.c
					.eval<{ providers?: string[] }>(
						"window.ytimesyDesktop.local.status()",
					)
					.catch(() => ({ providers: [] }))
			).providers ?? [];
		if (providers.includes("codex") && !providers.includes("anthropic")) return;
		await delay(500);
	}
	throw new Error(
		`The Codex CLI login was not taken into use: ${JSON.stringify(providers)}`,
	);
}

/**
 * The Super agent's script for "Retry the failed thread": list_models, then
 * retry_thread on the thread, then it reports both results in its answer.
 */
function retryScript(app: Desktop, threadId: string, ask: string) {
	app.model.script = (request) => {
		if (isWake(request)) return undefined;
		// The failing thread's first message is refused once: its turn fails.
		if (
			request.lastUser.includes(FAILING) &&
			!request.lastUser.includes(RETRY_TEXT) &&
			!request.lastUser.includes(ask) &&
			request.toolsSince === 0
		)
			return { status: 400 };
		if (!request.lastUser.includes(ask)) return undefined;
		if (request.toolsSince === 0)
			return { tool: { name: "list_models", input: {} } };
		if (request.toolsSince === 1)
			return { tool: { name: "retry_thread", input: { id: threadId } } };
		return { text: `Super agent done: ${request.lastToolResult}` };
	};
}

/**
 * A tool's result as the Super agent read it: the Claude Code route hands a
 * text result back JSON-quoted ("\"Retrying ...\""), the Codex route as is.
 */
function resultText(raw: string) {
	try {
		const parsed: unknown = JSON.parse(raw);
		return typeof parsed === "string" ? parsed : raw;
	} catch {
		return raw;
	}
}

/** The results the Super agent's tools gave, read from the scripted model's requests. */
async function toolResults(app: Desktop, ask: string) {
	const listed = await requestWhere(
		app,
		"carrying list_models's result",
		(r) => r.lastUser.includes(ask) && r.toolsSince === 1,
	);
	const retried = await requestWhere(
		app,
		"carrying retry_thread's result",
		(r) => r.lastUser.includes(ask) && r.toolsSince === 2,
	);
	return {
		models: resultText(listed.lastToolResult),
		retry: resultText(retried.lastToolResult),
	};
}

test("the Mac has only a Claude Code login: the Super agent lists its models, retries the failed thread, and the thread runs", () =>
	journey(
		context,
		"super-agent-retries-on-claude-code",
		async (app) => {
			await claudeCodeOnly(app);
			const ask = "Retry the failed thread";
			retryScript(app, "pending", ask);
			const { project, threadId } = await failedThread(app);
			retryScript(app, threadId, ask);
			await askSuperAgent(app, project.id, ask);
			const { models, retry } = await toolResults(app, ask);
			expect(models).not.toMatch(/No model is connected/);
			expect(models).toContain("local/claude-code/");
			expect(models).toContain("Claude Code on this computer");
			expect(retry).not.toMatch(/cannot be run here/);
			expect(retry).toContain(`Retrying "${FAILING}"`);
			// The thread runs again, on its own route, and answers.
			await requestWhere(app, "of the retried thread's turn", (r) =>
				r.lastUser.includes(RETRY_TEXT),
			);
			expect(await settles(app, threadId, ["idle"])).toBe("idle");
			await noProblems(app);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));

test("the Mac has only a Claude Code login: the Super agent starts a new thread on it, and the thread runs", () =>
	journey(
		context,
		"super-agent-starts-on-claude-code",
		async (app) => {
			await claudeCodeOnly(app);
			const project = await app.addProjectFromFolder();
			const ask = "Start a thread for the footer";
			const brief = "Add a footer with the year";
			app.model.script = (request) => {
				if (isWake(request) || !request.lastUser.includes(ask))
					return undefined;
				if (request.toolsSince === 0)
					return {
						tool: {
							name: "start_thread",
							input: { title: "Footer", brief },
						},
					};
				return { text: `Super agent done: ${request.lastToolResult}` };
			};
			const before = new Set((await app.chats()).map((chat) => chat.id));
			await askSuperAgent(app, project.id, ask);
			const started = await requestWhere(
				app,
				"carrying start_thread's result",
				(r) => r.lastUser.includes(ask) && r.toolsSince === 1,
			);
			expect(resultText(started.lastToolResult)).toContain('Started "Footer"');
			// The new thread runs on this computer, in the project, and answers.
			await requestWhere(app, "of the new thread's turn", (r) =>
				r.lastUser.includes(brief),
			);
			let thread: { id: string; state: string; projectId?: string } | undefined;
			for (let i = 0; i < 120 && thread?.state !== "idle"; i++) {
				thread = (await app.chats()).find(
					(chat) =>
						!before.has(chat.id) &&
						chat.role !== "y2" &&
						chat.id !== project.y2ChatId &&
						(chat.title ?? "").includes("Footer"),
				);
				await delay(500);
			}
			expect(thread?.state, "the started thread ran").toBe("idle");
			expect(thread?.projectId).toBe(project.id);
			await noProblems(app);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));

test("Claude Code on the Mac is signed out and there is no other login: the Super agent says so, never a generic 'no model'", () =>
	journey(
		context,
		"super-agent-no-login-says-why",
		async (app) => {
			await claudeCodeOnly(app);
			const ask = "Retry the failed thread";
			retryScript(app, "pending", ask);
			const { project, threadId } = await failedThread(app);
			retryScript(app, threadId, ask);
			// The Super agent's first tool call waits a few seconds; meanwhile
			// Claude Code signs out (its CLI says so at the app's next check), so
			// its tools run on a computer that has no usable login left.
			const scripted = app.model.script;
			app.model.script = (request) => {
				const decision = scripted?.(request);
				return request.lastUser.includes(ask) &&
					request.toolsSince === 0 &&
					decision &&
					"tool" in decision
					? { ...decision, delayMs: 8000 }
					: decision;
			};
			await askSuperAgent(app, project.id, ask);
			await requestWhere(app, "of the Super agent's turn", (r) =>
				r.lastUser.includes(ask),
			);
			writeFileSync(join(app.home, CLAUDE_SIGNED_OUT_FILE), "");
			await app.c.eval("window.ytimesyDesktop.local.checkClaudeCode()");
			const { models, retry } = await toolResults(app, ask);
			// The real reason, never a generic "no model" or "cannot be run here".
			const reason = /Claude Code on this computer is signed out/;
			expect(models).toMatch(reason);
			expect(retry).toMatch(reason);
			for (const said of [models, retry]) {
				expect(said).not.toMatch(/No model is connected/);
				expect(said).not.toMatch(/cannot be run here/);
			}
			// Nothing was sent: the thread stays failed.
			expect(
				(await app.chats()).find((chat) => chat.id === threadId)?.state,
			).toBe("failed");
		},
		{ repos: ["shop-app"], claudeCode: true },
	));

test("the Mac has only a Codex CLI login: the Super agent lists the ChatGPT plan's models, retries the failed thread, and the thread runs", () =>
	journey(
		context,
		"super-agent-retries-on-codex-cli",
		async (app) => {
			await codexCliOnly(app);
			const ask = "Retry the failed thread";
			retryScript(app, "pending", ask);
			const { project, threadId } = await failedThread(app, "codex");
			retryScript(app, threadId, ask);
			await askSuperAgent(app, project.id, ask, "codex");
			const { models, retry } = await toolResults(app, ask);
			expect(models).not.toMatch(/No model is connected/);
			expect(models).toContain("local/codex/");
			expect(models).toContain("ChatGPT plan (Codex) on this computer");
			expect(retry).not.toMatch(/cannot be run here/);
			expect(retry).toContain(`Retrying "${FAILING}"`);
			await requestWhere(app, "of the retried thread's turn", (r) =>
				r.lastUser.includes(RETRY_TEXT),
			);
			expect(await settles(app, threadId, ["idle"])).toBe("idle");
			await noProblems(app);
		},
		{ repos: ["shop-app"], codexCli: true },
	));
