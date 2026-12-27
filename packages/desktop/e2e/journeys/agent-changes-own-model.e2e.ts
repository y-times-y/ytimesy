import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// The owner's wish: an agent may move itself to another model or reasoning
// level, freely on a subscription, and asks the person before one that bills
// an API key. The chat says so in one quiet line, the message box follows, and
// the agent carries on by itself on the new model.

const ASK = "Move to a stronger model and finish this";
const SONNET = "claude-sonnet-5-5";
const CARD = `section[aria-label="Question from the agent"], .user-question`;

async function until(what: string, check: () => Promise<boolean>, ms = 60_000) {
	const end = Date.now() + ms;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(250);
	}
}
const pageHas = (app: Desktop, text: string) =>
	app.c.eval<boolean>(
		`document.body.innerText.includes(${JSON.stringify(text)})`,
		false,
	);
const pressOption = (app: Desktop, starts: string) =>
	app.c.eval<boolean>(
		`(() => { const b = [...document.querySelectorAll('.user-question-option')].find((e) => e.innerText.trim().startsWith(${JSON.stringify(starts)})); if (!b) return false; b.click(); return true; })()`,
		false,
	);

test("an agent asks before it moves itself to a model on a paid key, then carries on there by itself", () =>
	journey(
		context,
		"agent-changes-own-model",
		async (app) => {
			await app.addProjectFromFolder();
			const change = {
				tool: {
					name: "change_model",
					input: {
						model: `local/anthropic/${SONNET}`,
						reasoning: "high",
						continue: true,
					},
				},
			};
			app.model.script = (request) => {
				if (request.lastUser.includes("Your model change took effect"))
					return { text: "CARRIED-ON" };
				const asked = request.lastUser.includes(ASK);
				const agreed = request.lastUser.includes("Yes, use");
				if (asked || agreed)
					return request.toolsSince === 0 ? change : { text: "NOT-STOPPED" };
				return undefined;
			};
			const { chatId, model } = await app.startChat(ASK);
			expect(model).not.toContain("Sonnet");
			await until("the question", () =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector(${JSON.stringify(CARD)}))`,
					false,
				),
			);
			await app.waitForState(chatId, "idle", 30_000).catch(() => undefined);
			// Asked is not changed: nothing ran on the other model.
			expect(app.model.requests.map((one) => one.model)).not.toContain(SONNET);
			expect(await app.composerModel()).not.toContain("Sonnet");
			await app.shot("own-model-1-question");

			expect(await pressOption(app, "Yes, use")).toBe(true);
			await until("Send answer", () =>
				app.c.eval<boolean>(
					`(() => { const b = document.querySelector('.user-question-send:not([disabled])'); b?.click(); return Boolean(b); })()`,
					false,
				),
			);
			await until("the next turn", () => pageHas(app, "CARRIED-ON"));
			await app.waitForState(chatId, "idle", 30_000);
			const heard = app.model.requests.filter((one) =>
				one.lastUser.includes("Your model change took effect"),
			);
			// Only the agent itself: the Super agent is not told it as a message of the person's.
			expect(heard).toHaveLength(1);
			const carried = heard[0];
			expect(carried?.model).toBe(SONNET);
			expect(carried?.effort).toContain('"high"');
			expect(await pageHas(app, "by the agent")).toBe(true);
			// ytimesy's own words to the agent are not the person's to read.
			expect(await pageHas(app, "Your model change took effect")).toBe(false);
			expect(await pageHas(app, "NOT-STOPPED")).toBe(false);
			await until("the message box on the new model", async () =>
				(await app.composerModel()).includes("Sonnet"),
			);
			await app.shot("own-model-2-carried-on");

			// The person's next message runs on it too, and their own pick wins.
			// (Whole messages: the Super agent's wakes quote them.)
			await app.send("And now?");
			await app.waitForReply(chatId, "And now?");
			expect(
				app.model.requests.find((one) => one.lastUser === "And now?")?.model,
			).toBe(SONNET);
			await app.pickModel(model);
			await app.send("Back on mine");
			await app.waitForReply(chatId, "Back on mine");
			expect(
				app.model.requests.find((one) => one.lastUser === "Back on mine")
					?.model,
			).not.toBe(SONNET);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["own-model-app"] },
	));

// On the person's real Claude Code login (E2E_REAL_CLAUDE=<cli path>): a real
// model finds the tool, uses it and carries on, with no question on a plan.
const real = process.env.E2E_REAL_CLAUDE;
const REAL_BIN = real && real !== "1" ? real : "/opt/homebrew/bin/claude";

test.skipIf(!real)(
	"real Claude Code moves itself from Haiku to Sonnet and carries on",
	async () => {
		const profile = join(context.root, "profile-real-claude-model");
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			"agent-changes-own-model-real",
			async (app) => {
				const { chatId } = await app.startChatInAddedFolder(
					"Switch yourself to a Sonnet model at low reasoning and go on at once there. Once you run on Sonnet, reply with exactly: NOW-ON-SONNET",
					{ source: "claude-code", modelNamed: "Haiku" },
				);
				await until("the quiet line", () => pageHas(app, "by the agent"));
				await until("the message box on Sonnet", async () =>
					/sonnet/i.test(await app.composerModel()),
				);
				await until("the reply", () =>
					app.c.eval<boolean>(
						`[...document.querySelectorAll('[data-role=assistant]')].some((e) => e.innerText.includes("NOW-ON-SONNET"))`,
						false,
					),
				);
				await app.waitForState(chatId, "idle", 60_000);
				await app.shot("own-model-3-real-claude");
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["notes-app"], realClaude: REAL_BIN },
		);
	},
	300_000,
);
