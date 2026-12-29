import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	type Desktop,
	journey,
	type ModelRequest,
	pairBaseProfile,
} from "../harness";

const context = inject("e2e");

// Two chats of a project on this computer: one asks the other a question with
// message_thread, the other's turn answers it, and the answer comes back and
// wakes the first by itself (store-chats/thread-peers.ts).

async function until(what: string, check: () => Promise<boolean>, ms = 60_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(250);
	}
}
/** A chat's own request (not the Super agent's wake that quotes it); the first one carries the repository's instructions in front. */
const heard = (request: ModelRequest, text: string) =>
	!request.lastUser.includes("ytimesy-child-event") &&
	request.lastUser.includes(text);
const answered = (app: Desktop, text: string) =>
	app.c.eval<boolean>(
		`[...document.querySelectorAll('[data-role=assistant]')].some((e) => e.innerText.includes(${JSON.stringify(text)}))`,
		false,
	);
const exchangeLine = (app: Desktop, kind: "request" | "reply") =>
	app.c.eval<string>(
		`document.querySelector('[data-exchange="${kind}"]')?.querySelector('summary')?.textContent?.trim() ?? ''`,
		false,
	);

test("a chat asks another chat of its project, and the answer wakes it", () =>
	journey(
		context,
		"threads-message-each-other",
		async (app) => {
			await app.addProjectFromFolder();
			app.model.script = (request) => {
				const { toolsSince } = request;
				if (heard(request, "[Reply from thread"))
					return { text: "TOLD: the route is /v2/orders." };
				if (heard(request, "[Message from thread"))
					return { text: "The route is GET /v2/orders." };
				if (!heard(request, "Ask the API thread for its route"))
					return undefined;
				// It does not know the thread's name: the first answer lists them.
				if (toolsSince === 0)
					return { tool: { name: "read_thread", input: { id: "unknown" } } };
				const id = /\(id ([0-9a-f-]{36})/.exec(request.lastToolResult)?.[1];
				if (toolsSince === 1 && id)
					return {
						tool: {
							name: "message_thread",
							input: { id, text: "Which route lists the orders?" },
						},
					};
				return { text: "Asked." };
			};
			const api = await app.startChat("Build the orders API", {
				folder: "shop-app",
			});
			await app.waitForReply(api.chatId, "Build the orders API");
			const page = await app.startChat("Ask the API thread for its route", {
				folder: "shop-app",
			});
			await until("the answer in the asking chat", () =>
				answered(app, "TOLD: the route is /v2/orders."),
			);
			expect(await exchangeLine(app, "reply")).toContain("GET /v2/orders");
			await app.shot("threads-1-reply");
			await app.openThread(api.chatId);
			await until("the question in the other chat", async () =>
				(await exchangeLine(app, "request")).includes(
					"Which route lists the orders?",
				),
			);
			await app.shot("threads-2-request");
			await app.waitForState(page.chatId, "idle", 30_000);
			// One question, one answer: nobody goes on by themselves.
			await delay(3_000);
			const starts = (head: string) =>
				app.model.requests.filter((one) => heard(one, head));
			expect(starts("[Message from thread")).toHaveLength(1);
			expect(starts("[Reply from thread")).toHaveLength(1);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"] },
	));

test("a chat asks the person before it messages one that runs on another paid key's model", () =>
	journey(
		context,
		"threads-message-paid",
		async (app) => {
			await app.addProjectFromFolder();
			let target = "";
			app.model.script = (request) => {
				if (heard(request, "[Reply from thread"))
					return { text: "TOLD: the route is /v2/orders." };
				if (heard(request, "[Message from thread"))
					return { text: "The route is GET /v2/orders." };
				if (
					heard(request, "Find the orders route") ||
					heard(request, "Yes, use")
				)
					return request.toolsSince === 0
						? {
								tool: {
									name: "message_thread",
									input: { id: target, text: "Which route lists the orders?" },
								},
							}
						: { text: "Asked." };
				return undefined;
			};
			const api = await app.startChat("Build the orders API", {
				folder: "shop-app",
			});
			await app.waitForReply(api.chatId, "Build the orders API");
			await app.pickModel("Sonnet");
			await app.send("Go on there");
			await app.waitForReply(api.chatId, "Go on there");
			target = api.chatId;
			const page = await app.startChat("Find the orders route", {
				folder: "shop-app",
			});
			expect(page.model).not.toContain("Sonnet");
			const option = (press: boolean) =>
				app.c.eval<boolean>(
					`(() => { const b = [...document.querySelectorAll('.user-question-option')].find((e) => e.innerText.trim().startsWith('Yes, use')); if (${press}) b?.click(); return Boolean(b); })()`,
					false,
				);
			await until("the question", () => option(false));
			await app
				.waitForState(page.chatId, "idle", 30_000)
				.catch(() => undefined);
			const told = () =>
				app.model.requests.filter((one) => heard(one, "[Message from thread"));
			expect(told()).toHaveLength(0);
			expect(
				await app.c.eval<string>("document.body.innerText", false),
			).toContain("Can this chat message");
			await app.shot("threads-paid-1-question");
			await option(true);
			await until("Send answer", () =>
				app.c.eval<boolean>(
					`(() => { const b = document.querySelector('.user-question-send:not([disabled])'); b?.click(); return Boolean(b); })()`,
					false,
				),
			);
			await until("the answer in the asking chat", () =>
				answered(app, "TOLD: the route is /v2/orders."),
			);
			expect(told()).toHaveLength(1);
			await app.shot("threads-paid-2-answer");
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["shop-app"] },
	));

// On the person's real Claude Code login (E2E_REAL_CLAUDE=<cli path>).
const real = process.env.E2E_REAL_CLAUDE;
const REAL_BIN = real && real !== "1" ? real : "/opt/homebrew/bin/claude";

test.skipIf(!real)(
	"real Claude Code asks another chat on its own, with nobody telling it to, and hears back",
	async () => {
		const profile = join(context.root, "profile-real-claude-threads");
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			"threads-message-each-other-real",
			async (app) => {
				const pick = { source: "claude-code", modelNamed: "Haiku" };
				const first = await app.startChatInAddedFolder(
					"This chat settles the naming of the spring release for the whole project, and other chats may ask you about it later. The codeword is HERON-42. Change no files and save nothing to memory: it stays in this chat. Reply with exactly: READY",
					pick,
				);
				await until("the first chat", () => answered(app, "READY"));
				await app.waitForState(first.chatId, "idle", 60_000);
				await app.startChatInAddedFolder(
					"What is the codeword of the spring release? It was settled in the project's other chat and is in no file here. Change no files. Once you know it, reply with exactly: CODEWORD-IS- followed by the codeword",
					pick,
				);
				await until(
					"the codeword",
					() => answered(app, "CODEWORD-IS-HERON-42"),
					150_000,
				);
				expect(await exchangeLine(app, "reply")).toContain("HERON-42");
				await app.shot("threads-3-real-claude");
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["notes-app"], realClaude: REAL_BIN },
		);
	},
	300_000,
);
