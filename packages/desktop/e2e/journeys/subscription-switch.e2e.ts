import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// The owner's wish: a chat on this computer whose subscription runs out goes on
// by itself on the next one signed in here, in the same turn, as cloud chats
// do. It never moves onto a paid API key by itself.

const page = (app: Desktop) =>
	app.c.eval<string>("document.body.innerText", false);
const isClaude = (model: string | null) => /claude/i.test(model ?? "");
/** The thread's own turn, not a wake that quotes it nor the message box's suggestion. */
const isTurn = (request: { lastUser: string; allUserText: string }) =>
	!request.allUserText.includes("ytimesy-child-event") &&
	!request.lastUser.startsWith("Suggestion request");
const SPENT = { status: 429, spent: true } as const;

async function takenIntoUse(app: Desktop, provider: "codex" | "xai") {
	await waitUntil(
		async () =>
			(
				(await app.c.eval<{ providers?: string[] }>(
					"window.ytimesyDesktop.local.status()",
				)) ?? {}
			).providers?.includes(provider) === true,
		`the ${provider} login taken into use`,
		60_000,
	);
}

for (const [from, to, spent] of [
	["claude-code", "ChatGPT", isClaude],
	["codex", "Claude", (model: string | null) => !isClaude(model)],
	["claude-code", "Grok", isClaude],
	["xai", "Claude", (model: string | null) => !isClaude(model)],
] as const)
	test(`a chat on a used-up ${from === "xai" ? "Grok" : from} plan goes on by itself on ${to}`, () =>
		journey(
			context,
			`subscription-switch-${from}-${to}`,
			async (app) => {
				const grok = from === "xai" || to === "Grok";
				await takenIntoUse(app, grok ? "xai" : "codex");
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("First, all is well", {
					// The picker lists Grok under its maker.
					source: from === "xai" ? "x-ai" : from,
				});
				await app.waitForReply(chatId, "First, all is well");
				const before = await app.composerModel();

				// The plan runs out in the middle of the work, after a command.
				const ask = "Finish the parser please";
				app.model.script = (request) => {
					if (!request.allUserText.includes(ask) || !isTurn(request))
						return undefined;
					if (!spent(request.model)) return { text: "PARSER-FINISHED" };
					return request.toolsSince
						? SPENT
						: {
								text: "LOOKED-AT-IT-FIRST",
								tool: {
									name: from === "claude-code" ? "Bash" : "bash",
									input: { command: "sleep 1" },
								},
							};
				};
				await app.send(ask);
				await waitUntil(
					async () => (await page(app)).includes("PARSER-FINISHED"),
					"the answer from the other subscription",
					60_000,
				);
				await app.waitForState(chatId, "idle", 30_000);
				await app.shot(`subscription-switch-${from}-${to}`);

				const shown = await page(app);
				expect(shown).toContain("so this chat continued on");
				// Nothing failed for the person, and nothing asks for them.
				expect(shown).not.toMatch(/hit your limit|usage limit reached/i);
				// The next model was told the request and what was already done.
				const took = app.model.requests.filter(
					(one) =>
						one.allUserText.includes(ask) && isTurn(one) && !spent(one.model),
				);
				expect(took.length).toBeGreaterThan(0);
				expect(took[0]?.allUserText).toMatch(/Carry on with the person's/);
				// The line says who wrote the answer, so it stands above it.
				expect(shown.indexOf("so this chat continued on")).toBeLessThan(
					shown.indexOf("PARSER-FINISHED"),
				);
				// ytimesy's own words to the model are not the person's to read.
				expect(shown).not.toContain("Runtime status");
				// The message box follows, and the next message stays there.
				await waitUntil(
					async () => (await app.composerModel()) !== before,
					"the message box on the new model",
				);
				app.model.script = undefined;
				await app.send("And one more thing");
				await app.waitForReply(chatId, "And one more thing");
				await delay(500);
				const last = app.model.requestsFor("And one more thing");
				expect(last.length).toBeGreaterThan(0);
				expect(last.every((one) => !spent(one.model))).toBe(true);
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{
				repos: ["parser-app"],
				claudeCode: true,
				...(from === "xai" || to === "Grok"
					? { grok: "plan" as const }
					: { codexCli: true }),
			},
		));

for (const key of ["the usual", "an xAI"])
	test(`with only ${key} paid key left, a chat on a used-up Claude login stops and says why`, () =>
		journey(
			context,
			`subscription-switch-key-${key.replace(" ", "-")}`,
			async (app) => {
				if (key === "an xAI") {
					await app.c.eval(
						"window.ytimesyDesktop.local.setModelKey('xai', 'xai-e2e-key')",
					);
					await takenIntoUse(app, "xai");
				}
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("First, all is well", {
					source: "claude-code",
				});
				await app.waitForReply(chatId, "First, all is well");
				const ask = "Finish the parser please";
				app.model.script = (request) =>
					request.allUserText.includes(ask) && isTurn(request)
						? SPENT
						: undefined;
				const asked = app.model.requests.length;
				await app.send(ask);
				await waitUntil(
					async () => /hit your limit/i.test(await page(app)),
					"why it stopped",
					60_000,
				);
				await delay(1_000);
				expect(await page(app)).not.toContain("continued on");
				// Nobody else was asked: the key pays for nothing.
				expect(
					app.model.requests
						.slice(asked)
						.filter((one) => one.allUserText.includes(ask) && isTurn(one)),
				).toHaveLength(1);
			},
			{ repos: ["parser-app"], claudeCode: true, grok: "key" },
		));

test("a subagent on a used-up Claude login finishes its work on ChatGPT, and its lead hears only the result", () =>
	journey(
		context,
		"subscription-switch-subagent",
		async (app) => {
			await takenIntoUse(app, "codex");
			await app.addProjectFromFolder();
			const ask = "Have someone look at it";
			const brief = "SUBAGENT-BRIEF: look. Report in one line.";
			let toLead = "";
			app.model.script = (request) => {
				if (!isTurn(request)) return undefined;
				if (request.allUserText.includes("SUBAGENT-DONE")) {
					toLead = request.allUserText;
					return { text: "LEAD-HEARD-IT" };
				}
				if (request.allUserText.includes("SUBAGENT-BRIEF"))
					return isClaude(request.model) ? SPENT : { text: "SUBAGENT-DONE" };
				if (!request.allUserText.includes(ask)) return undefined;
				return request.toolsSince
					? { text: "Asked." }
					: {
							tool: {
								name: "agent",
								input: {
									role: "researcher",
									title: "Look at it",
									brief,
									model: "local/claude-code/claude-opus-5-6",
								},
							},
						};
			};
			const { chatId } = await app.startChat(ask, { source: "codex" });
			await waitUntil(
				async () => (await page(app)).includes("LEAD-HEARD-IT"),
				"the lead's answer to the report",
				60_000,
			);
			await app.waitForState(chatId, "idle", 30_000);
			const ran = app.model.requests
				.filter((one) => isTurn(one) && one.lastUser.length > 0)
				.filter(
					(one) =>
						one.allUserText.includes("SUBAGENT-BRIEF") &&
						!one.allUserText.includes(ask),
				)
				.map((one) => isClaude(one.model));
			expect(ran[0]).toBe(true);
			expect(ran.at(-1)).toBe(false);
			expect(toLead).not.toMatch(/hit your limit/i);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["parser-app"], claudeCode: true, codexCli: true },
	));
