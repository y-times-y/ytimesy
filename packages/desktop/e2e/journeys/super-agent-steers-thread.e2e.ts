import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey, type ModelRequest } from "../harness";

const context = inject("e2e");

// The owner's bug (2026-12-23): the Super agent said it steered a working
// thread on this computer, but the message waited for the thread's turn to end.
// A steer must be read by the turn that runs, and the tool must say what
// really happened.

const ASK = "Run the slow command";
const TELL = "Tell the working thread about the short form";
const STEER = "Correction: use the short form";

async function until<T>(
	what: string,
	probe: () => T | undefined | false | Promise<T | undefined | false>,
	ms = 60_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(200);
	}
}

for (const source of ["anthropic", "claude-code"] as const) {
	const claude = source === "claude-code";
	test(`the Super agent steers a working thread (${claude ? "Claude Code" : "a key"}): its running turn reads the message before it ends`, () =>
		journey(
			context,
			`super-agent-steers-${source}`,
			async (app) => {
				const project = await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");

				// The thread works on a command until the steer was sent (the
				// stand-in Claude Code only knows `sleep`).
				const started = join(app.dir, "command-started");
				const go = join(app.dir, "command-may-end");
				let asked = 0;
				const byAgent = (request: ModelRequest) =>
					request.lastUser.includes(TELL);
				app.model.script = (request) => {
					if (byAgent(request))
						return request.toolsSince === 0
							? {
									tool: {
										name: "message_thread",
										input: { id: chatId, text: STEER, mode: "steer" },
									},
								}
							: { text: "Told it." };
					if (!request.lastUser.includes(ASK) || request.toolsSince !== 0)
						return undefined;
					asked++;
					return {
						tool: claude
							? { name: "Bash", input: { command: "sleep 45" } }
							: {
									name: "bash",
									input: {
										command: `echo run >> '${started}'; for i in $(seq 1 450); do [ -f '${go}' ] && break; sleep 0.2; done`,
									},
								},
					};
				};
				app.model.sent.add(STEER);
				await app.send(ASK);
				await app.waitForState(chatId, "running", 30_000);
				const runs = () =>
					claude
						? asked
						: existsSync(started)
							? readFileSync(started, "utf8").trim().split("\n").length
							: 0;
				await until("the command running", () => runs() > 0);

				await until("the project's Super agent", async () =>
					(await app.superAgentRows()).some(
						(row) => row.projectId === project.id && !row.pending,
					),
				);
				await app.openSuperAgent(project.id);
				await app.pickModel(0, source);
				await app.send(TELL);
				const told = await until("message_thread's result", () =>
					app.model.requests.find(
						(request) => byAgent(request) && request.toolsSince === 1,
					),
				);
				expect(told.lastToolResult).toContain("STEERED");
				expect(told.lastToolResult).not.toContain("QUEUED");
				expect(
					(await app.chats()).find((chat) => chat.id === chatId)?.state,
					"the thread still works on its command",
				).toBe("running");
				writeFileSync(go, "");

				// The same turn reads it: the request carries the first message too,
				// and that message was never answered on its own.
				const [read] = await until(
					"the thread reading the steer",
					() => {
						const found = app.model.requestsFor(STEER);
						return found.length > 0 && found;
					},
					90_000,
				);
				expect(read?.allUserText).toContain(ASK);
				await app.openThread(chatId);
				await app.waitForReply(chatId, STEER, 45_000);
				const text = await app.c.eval<string>("document.body.innerText", false);
				expect(text, "one turn, one answer").not.toContain(`Echo: ${ASK}`);
				expect(app.model.requestsFor(STEER), "read once").toHaveLength(1);
				expect(runs(), "the command ran once").toBe(1);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["shop-app"], claudeCode: claude },
		));
}
