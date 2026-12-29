import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { withoutPaidKeyQuestions } from "../paid-key-setting";

const context = inject("e2e");

// The owner's report: the main agent could not run its helpers on different
// models or reasoning levels, nor could the helpers, which start helpers of
// their own (three levels deep). In a chat on This computer the agent's list
// of models was always empty. Here the chat's agent, its helper and that
// helper's helper each choose; every helper runs on what was chosen, and the
// agents list says so. The fake key bills per use, so "Ask before using a paid
// key" is off here (agent-changes-own-model.e2e.ts has it on).

const ASK = "Look into it with helpers on other models";
const LEVELS = [
	{ mark: "LEVEL-ONE", model: "claude-haiku-5-5", reasoning: "low" },
	{ mark: "LEVEL-TWO", model: "claude-sonnet-5-5", reasoning: "high" },
	{ mark: "LEVEL-THREE", model: "claude-opus-5-5", reasoning: "max" },
] as const;
const SHOWN = [
	"Claude Haiku 5.5 · Low",
	"Claude Sonnet 5.5 · High",
	"Claude Opus 5.5 · Max",
];

const start = (level: (typeof LEVELS)[number] | undefined) =>
	level && {
		tool: {
			name: "agent",
			input: {
				role: "researcher",
				title: `Look at ${level.mark}`,
				brief: `${level.mark}: look. Report in one line.`,
				model: `local/anthropic/${level.model}`,
				reasoning: level.reasoning,
			},
		},
	};

test("the agent and its helpers choose each helper's model and reasoning level, three levels deep, and the agents list shows them", () =>
	withoutPaidKeyQuestions(context, () =>
		journey(
			context,
			"helper-model-choice",
			async (app) => {
				await app.addProjectFromFolder();
				let listed = "";
				let refused = "";
				app.model.script = (request) => {
					if (request.lastUser.includes(ASK)) {
						if (request.toolsSince === 0)
							return { tool: { name: "agent_models", input: {} } };
						if (request.toolsSince === 1) {
							listed = request.lastToolResult;
							return {
								tool: {
									name: "agent",
									input: {
										role: "researcher",
										title: "Nowhere",
										brief: "look",
										model: "gpt-6-luna",
									},
								},
							};
						}
						if (request.toolsSince === 2) {
							refused = request.lastToolResult;
							return start(LEVELS[0]);
						}
						return undefined;
					}
					const at = LEVELS.findIndex((level) =>
						request.lastUser.includes(`${level.mark}: look`),
					);
					if (at < 0) return undefined;
					return (
						(request.toolsSince === 0 && start(LEVELS[at + 1])) || {
							text: `${LEVELS[at]?.mark} done`,
						}
					);
				};
				const { chatId } = await app.startChat(ASK);
				await app.waitForReply(chatId, ASK, 90_000);

				const wrong: string[] = [];
				const ranAt = (mark: string) =>
					app.model.requests.find((request) =>
						request.lastUser.includes(`${mark}: look`),
					);
				const end = Date.now() + 90_000;
				while (Date.now() < end && !LEVELS.every((level) => ranAt(level.mark)))
					await delay(500);
				for (const level of LEVELS) {
					const ran = ranAt(level.mark);
					if (ran?.model !== level.model)
						wrong.push(
							`${level.mark} ran on ${ran?.model}, not ${level.model}`,
						);
					if (!ran?.effort?.includes(`"${level.reasoning}"`))
						wrong.push(
							`${level.mark} ran at ${ran?.effort}, not ${level.reasoning}`,
						);
				}
				for (const level of LEVELS)
					if (!listed.includes(`local/anthropic/${level.model}`))
						wrong.push(
							`agent_models does not list ${level.model}: ${listed.slice(0, 300)}`,
						);
				// A cloud model from a chat on this computer: refused, never swapped.
				if (
					!refused.includes('Unknown model \\"gpt-6-luna\\"') &&
					!refused.includes('Unknown model "gpt-6-luna"')
				)
					wrong.push(`a cloud model was not refused: ${refused.slice(0, 300)}`);

				let shown: string[] = [];
				const shownEnd = Date.now() + 30_000;
				while (Date.now() < shownEnd) {
					shown = await app.c.eval<string[]>(
						`(() => {
						const panel = document.querySelector('.agent-panel');
						if (panel && panel.getAttribute('data-expanded') !== 'true') panel.querySelector('.agent-panel-summary')?.click();
						const more = document.querySelector('.agent-panel-more[aria-expanded="false"]');
						more?.click();
						return [...document.querySelectorAll('.agent-panel .agent-row-model')].map((e) => e.textContent.trim());
					})()`,
						false,
					);
					if (SHOWN.every((text) => shown.includes(text))) break;
					await delay(500);
				}
				for (const text of SHOWN)
					if (!shown.includes(text))
						wrong.push(
							`the agents list does not show "${text}" (${shown.join(" | ")})`,
						);
				await app.shot("helper-model-choice", process.env.E2E_ARTIFACTS);
				await app
					.waitForState(chatId, "idle", 60_000)
					.catch((error: Error) => wrong.push(error.message));
				const { toasts, pageErrors } = await app.problems();
				if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
				if (pageErrors.length)
					wrong.push(`page errors: ${pageErrors.join(" | ")}`);
				expect(wrong).toEqual([]);
			},
			{ repos: ["model-choice-app"] },
		),
	));
