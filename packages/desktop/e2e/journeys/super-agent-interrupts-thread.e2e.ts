import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey, type ModelRequest } from "../harness";

const context = inject("e2e");

// Until beta.11 a Super agent on this computer could not stop a thread: an
// interrupt was refused. Now it is the person's own Stop, then the message.

const ASK = "Run the slow command";
const WRONG = "Tell the thread it is in the wrong folder";
const NOW = "Wrong folder, use the other one instead";
const HALT = "Stop that thread now";

async function until<T>(
	what: string,
	probe: () => T | undefined | false | Promise<T | undefined | false>,
	ms = 45_000,
): Promise<T> {
	const end = Date.now() + ms;
	for (;;) {
		const value = await probe();
		if (value) return value;
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(100);
	}
}

for (const source of ["anthropic", "claude-code"] as const) {
	const claude = source === "claude-code";
	test(`the Super agent interrupts and stops a working thread (${claude ? "Claude Code" : "a key"})`, () =>
		journey(
			context,
			`super-agent-interrupts-${source}`,
			async (app) => {
				const project = await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				let commands = 0;
				const by = (words: string) => (asked: ModelRequest) =>
					asked.lastUser.includes(words);
				app.model.script = (asked) => {
					for (const [words, tool] of [
						[
							WRONG,
							{
								name: "message_thread",
								input: { id: chatId, text: NOW, mode: "interrupt" },
							},
						],
						[HALT, { name: "stop_thread", input: { id: chatId } }],
					] as const)
						if (by(words)(asked))
							return asked.toolsSince === 0 ? { tool } : { text: "Done." };
					if (!asked.lastUser.includes(ASK) || asked.lastUser.includes(NOW))
						return undefined;
					if (asked.toolsSince !== 0) return undefined;
					commands++;
					return {
						tool: {
							name: claude ? "Bash" : "bash",
							input: { command: "sleep 90" },
						},
					};
				};
				const result = (words: string) =>
					until(`the tool's answer to "${words}"`, () =>
						app.model.requests.find(
							(asked) => by(words)(asked) && asked.toolsSince === 1,
						),
					);
				const state = async () =>
					(await app.chats()).find((chat) => chat.id === chatId)?.state;

				await app.send(ASK);
				await until("the command running", () => commands === 1);
				await until("the project's Super agent", async () =>
					(await app.superAgentRows()).some(
						(row) => row.projectId === project.id && !row.pending,
					),
				);
				await app.openSuperAgent(project.id);
				await app.pickModel(0, source);
				app.model.sent.add(NOW);
				const sentAt = Date.now();
				await app.send(WRONG);
				const read = await until("the thread reading the message", () =>
					app.model.requestsFor(NOW).find((asked) => !by(WRONG)(asked)),
				);
				console.info(
					`INTERRUPT | ${source} | ${((Date.now() - sentAt) / 1000).toFixed(1)} s`,
				);
				expect(read).toBeTruthy();
				expect(
					Date.now() - sentAt,
					"long before the command's end",
				).toBeLessThan(30_000);
				expect((await result(WRONG)).lastToolResult).toContain("INTERRUPTED");
				await app.openThread(chatId);
				await app.waitForReply(chatId, NOW, 45_000);
				await app.waitForState(chatId, "idle", 15_000);
				expect(
					await app.c.eval<string>("document.body.innerText", false),
				).not.toContain(`Echo: ${ASK}`);

				// Stop alone: the turn ends and nothing else starts.
				await app.send(ASK);
				await until("the second command running", () => commands === 2);
				await app.openSuperAgent(project.id);
				await app.send(HALT);
				expect((await result(HALT)).lastToolResult).toContain("Stopped");
				await until(
					"the thread stopped",
					async () => (await state()) !== "running",
					15_000,
				);
				await delay(2_000);
				expect(await state()).not.toBe("running");
				expect(commands).toBe(2);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["shop-app"], claudeCode: claude },
		));
}
