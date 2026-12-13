import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";

const context = inject("e2e");

// Super agents of one project talk to each other (src/domain/agent-exchange.ts):
// one asks another with `message_agent`, the other's turn answers in its final
// reply, and that reply comes back into the asker's chat and wakes it. An
// exchange goes at most three hops; an agent with "Ask me first" on sends only
// in a turn the person started.

/** Waits up to 15 s for the project's Super agent row to be ready (not the pending row). */
async function readyRow(app: Desktop, projectId: string) {
	for (let i = 0; i < 30; i++) {
		const rows = await app.superAgentRows();
		if (rows.some((row) => row.projectId === projectId && !row.pending)) return;
		await delay(500);
	}
	throw new Error(
		`No ready Super agent row for ${projectId}: ${JSON.stringify(await app.superAgentRows())}`,
	);
}

/** A model request the journey waits for (up to `ms`), or a clear failure naming what came instead. */
async function requestWhere(
	app: Desktop,
	what: string,
	match: (request: ModelRequest) => boolean,
	ms = 60_000,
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
						lastToolResult: r.lastToolResult.slice(0, 200),
					})),
				)}`,
			);
		await delay(500);
	}
}

/** Waits for a folded exchange line of this kind in the open chat; returns its text. */
async function exchangeLine(app: Desktop, kind: "request" | "reply") {
	const selector = `document.querySelector('[data-exchange="${kind}"]')`;
	const end = Date.now() + 30_000;
	for (;;) {
		const text = await app.c.eval<string | null>(
			`(${selector})?.querySelector('summary')?.textContent?.trim() ?? null`,
			false,
		);
		if (text) return text;
		if (Date.now() > end)
			throw new Error(`The open chat shows no "${kind}" exchange line`);
		await delay(500);
	}
}

/** No error toast and no uncaught page error after the page loaded. */
async function noProblems(app: Desktop) {
	const { toasts, pageErrors } = await app.problems();
	expect(toasts, "error toasts").toEqual([]);
	expect(pageErrors, "page errors").toEqual([]);
}

/** A project of this computer with its own Super agent (A) and an added one (B, "Scout"). */
async function twoAgents(app: Desktop) {
	const project = await app.addProjectFromFolder();
	const done = await app.startChat("Write the release notes", {
		folder: "shop-app",
	});
	await app.waitForReply(done.chatId, "Write the release notes");
	await readyRow(app, project.id);
	await app.openSuperAgent(project.id);
	const scout = await app.addSuperAgent(project.id, "Scout", "testing");
	return { project, a: project.y2ChatId as string, b: scout.id };
}

const isReply = (request: ModelRequest) =>
	request.lastUser.includes("[Reply from");
const isRequest = (request: ModelRequest) =>
	request.lastUser.includes("[Message from");

test("a person asks their Super agent to check with Scout: Scout answers, the answer comes back and wakes the first agent", () =>
	journey(
		context,
		"super-agents-talk-ask",
		async (app) => {
			const { a, b } = await twoAgents(app);
			app.model.script = (request) => {
				// A woken by Scout's answer: it tells the person.
				if (isReply(request))
					return { text: "Super agent: Scout says the tests pass." };
				// Scout, asked by A: it answers in its final reply.
				if (
					isRequest(request) &&
					request.lastUser.includes("Do the tests pass")
				)
					return { text: "Scout: all 42 tests pass." };
				// The person's ask in A: A messages Scout once, then ends its turn.
				if (request.lastUser.includes("Check with Scout"))
					return request.toolsSince === 0
						? {
								tool: {
									name: "message_agent",
									input: { id: b, text: "Do the tests pass on main?" },
								},
							}
						: { text: "Super agent: asked Scout." };
				return undefined;
			};
			await app.send("Check with Scout whether the tests pass");

			const sent = await requestWhere(
				app,
				"carrying message_agent's result",
				(r) => r.lastUser.includes("Check with Scout") && r.toolsSince > 0,
			);
			expect(sent.lastToolResult).toContain("Sent to");
			// Scout's turn started from A's request, marked as not the person.
			const asked = await requestWhere(
				app,
				"of Scout's turn",
				(r) =>
					isRequest(r) && r.lastUser.includes("Do the tests pass on main?"),
			);
			expect(asked.lastUser).toContain("not the person");
			expect(asked.lastUser).toContain("hop 1 of 3");
			// A woken by the answer: a new request in A's chat that carries it.
			const woken = await requestWhere(
				app,
				"waking A with Scout's answer",
				(r) => isReply(r) && r.lastUser.includes("all 42 tests pass"),
			);
			expect(woken.lastUser).toContain("You asked: Do the tests pass on main?");
			await app.waitForState(a, "idle", 60_000).catch(() => undefined);

			// Scout's chat shows the request as one folded line.
			await app.openSuperAgentChat(b);
			expect(await exchangeLine(app, "request")).toContain(
				"Do the tests pass on main?",
			);
			// A's chat shows the answer as one folded line, then A's own reply.
			await app.openSuperAgentChat(a);
			expect(await exchangeLine(app, "reply")).toContain("all 42 tests pass");
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));

test("agents passing a question back and forth stop after three hops: the fourth send says so", () =>
	journey(
		context,
		"super-agents-talk-hops",
		async (app) => {
			const { a, b } = await twoAgents(app);
			// relay 1: A -> Scout (hop 1); relay 2: Scout -> A (hop 2);
			// relay 3: A -> Scout (hop 3); relay 4: Scout -> A is refused.
			const next = (n: number, to: string) => ({
				tool: {
					name: "message_agent",
					input: { id: to, text: `relay ${n} of the build question` },
				},
			});
			app.model.script = (request) => {
				if (isReply(request)) return { text: "Noted the answer." };
				const relay = /relay (\d) of the build question/.exec(request.lastUser);
				if (isRequest(request) && relay) {
					const n = Number(relay[1]);
					if (request.toolsSince > 0) return { text: `Done with relay ${n}.` };
					return next(n + 1, n % 2 === 1 ? a : b);
				}
				if (request.lastUser.includes("Start the build relay"))
					return request.toolsSince === 0
						? next(1, b)
						: { text: "Super agent: relay started." };
				return undefined;
			};
			await app.send("Start the build relay");

			for (const n of [1, 2, 3])
				await requestWhere(
					app,
					`of the turn relay ${n} started`,
					(r) => isRequest(r) && r.lastUser.includes(`relay ${n} of the build`),
				);
			const fourth = await requestWhere(
				app,
				"carrying the fourth send's result",
				(r) =>
					isRequest(r) &&
					r.lastUser.includes("relay 3 of the build") &&
					r.toolsSince > 0,
			);
			expect(fourth.lastToolResult).toMatch(/hops/);
			expect(fourth.lastToolResult).toContain("Not sent");
			// No fourth request was ever delivered.
			await delay(3000);
			expect(
				app.model.requests.some(
					(r) => isRequest(r) && r.lastUser.includes("relay 4 of the build"),
				),
			).toBe(false);
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));

test("Scout has Ask me first on: it messages another agent when the person asks, not when another agent's request started its turn", () =>
	journey(
		context,
		"super-agents-talk-ask-first",
		async (app) => {
			const { project, a, b } = await twoAgents(app);
			await app.setAskFirst("Scout", true);
			expect(
				(await app.superAgentsOf(project.id))?.find((agent) => agent.id === b)
					?.askFirst,
			).toBe(true);
			app.model.script = (request) => {
				if (isReply(request)) return { text: "Noted the answer." };
				// Scout asked by A: it tries to pass the question on.
				if (
					isRequest(request) &&
					request.lastUser.includes("Is the deploy ready")
				)
					return request.toolsSince === 0
						? {
								tool: {
									name: "message_agent",
									input: { id: a, text: "Who owns the deploy?" },
								},
							}
						: { text: "Scout: I would ask who owns the deploy." };
				// The person asks Scout itself: it may send.
				if (request.lastUser.includes("Ask the first agent about the logs"))
					return request.toolsSince === 0
						? {
								tool: {
									name: "message_agent",
									input: { id: a, text: "Where are the logs kept?" },
								},
							}
						: { text: "Scout: asked." };
				if (request.lastUser.includes("Where are the logs kept"))
					return { text: "Super agent: in logs/." };
				// The person asks A, which asks Scout.
				if (request.lastUser.includes("Ask Scout about the deploy"))
					return request.toolsSince === 0
						? {
								tool: {
									name: "message_agent",
									input: { id: b, text: "Is the deploy ready?" },
								},
							}
						: { text: "Super agent: asked Scout." };
				return undefined;
			};

			// The person asks Scout: Ask me first allows it.
			await app.openSuperAgentChat(b);
			await app.send("Ask the first agent about the logs");
			const own = await requestWhere(
				app,
				"carrying Scout's own send result",
				(r) =>
					r.lastUser.includes("Ask the first agent about the logs") &&
					r.toolsSince > 0,
			);
			expect(own.lastToolResult).toContain("Sent to");
			await requestWhere(
				app,
				"of A's turn Scout's request started",
				(r) => isRequest(r) && r.lastUser.includes("Where are the logs kept"),
			);

			// A asks Scout: Scout's turn was started by an agent, so it may not send.
			await app.openSuperAgentChat(a);
			await app.send("Ask Scout about the deploy");
			const refused = await requestWhere(
				app,
				"carrying Scout's refused send",
				(r) =>
					isRequest(r) &&
					r.lastUser.includes("Is the deploy ready") &&
					r.toolsSince > 0,
			);
			expect(refused.lastToolResult).toContain("Ask me first");
			expect(refused.lastToolResult).toContain("Not sent");
			await delay(3000);
			expect(
				app.model.requests.some(
					(r) => isRequest(r) && r.lastUser.includes("Who owns the deploy"),
				),
			).toBe(false);
			// Scout's answer still goes back to A.
			await requestWhere(
				app,
				"waking A with Scout's answer",
				(r) =>
					isReply(r) && r.lastUser.includes("I would ask who owns the deploy"),
			);
			await noProblems(app);
		},
		{ repos: ["shop-app"] },
	));
