import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// The owner's report: in a chat on the Mac (Claude Code), the agent was asked
// to reopen a panel in Premiere and screenshot it. Computer use was off, so it
// had no desktop tools and no idea ytimesy has its own: it said desktop
// control was not available and sent the person to another app. Now the agent
// can ask for it: a "Turn on computer use" card shows in the chat, one click
// turns the switch on (as Settings does), and the agent then uses the tools.
// A stand-in helper (YTIMESY_DEV_COMPUTER_FAKE) stands in for the Mac's helper.

const CARD = `section[aria-label="Computer use"]`;
const cardState = (app: Desktop) =>
	app.c.eval<{ shown: boolean; button: string | null; status: string }>(
		`(() => {
			const card = document.querySelector('${CARD}');
			return {
				shown: Boolean(card),
				button: card?.querySelector('button.plan-proposal-approve')?.textContent?.trim() ?? null,
				status: card?.querySelector('.plan-proposal-status')?.textContent?.trim() ?? '',
			};
		})()`,
		false,
	);

const computerEnv = (answers: string) => (dir: string) => ({
	YTIMESY_DEV_COMPUTER_FAKE: "1",
	YTIMESY_DEV_COMPUTER_ANSWERS: answers,
	YTIMESY_DEV_COMPUTER_LOG: join(dir, "computer-questions.jsonl"),
});
const questionsAsked = (app: Desktop) => {
	try {
		return readFileSync(join(app.dir, "computer-questions.jsonl"), "utf8")
			.split("\n")
			.filter(Boolean).length;
	} catch {
		return 0;
	}
};

async function openComputerSettings(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.settings-nav'))`,
				false,
			),
		"Settings",
	);
	await app.c.eval(
		`[...document.querySelectorAll('.settings-nav button')].find(b => /computer/i.test(b.textContent))?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('[data-kind="computer-use"]'))`,
				false,
			),
		"Settings, Computer use",
	);
}

test("Claude Code: with computer use off the agent asks for it, the card turns it on with one click, and the agent then uses the desktop", () =>
	journey(
		context,
		"computer-use-off-claude-code",
		async (app) => {
			await app.addProjectFromFolder();
			const wrong: string[] = [];
			const ask = "Reopen the Effects panel in Premiere and screenshot it";
			// What the card sends by itself (COMPUTER_USE_ON_TEXT).
			const second = "Computer use is on. Carry on.";
			app.model.script = (request) => {
				if (request.lastUser.includes(second)) {
					if (request.toolsSince === 0)
						return {
							tool: {
								name: "mcp__ytimesy__computer_get_app_state",
								input: { app: "Premiere Pro" },
							},
						};
					return undefined;
				}
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0)
					return {
						tool: {
							name: "mcp__ytimesy__request_computer_use",
							input: { reason: "Reopen the Effects panel in Premiere" },
						},
					};
				return undefined;
			};
			const { chatId } = await app.startChat(ask, { source: "claude-code" });
			await app.waitForReply(chatId, ask, 90_000);

			// The card: one line and a button, and the switch is still off.
			await waitUntil(async () => (await cardState(app)).shown, "the card");
			const before = await cardState(app);
			if (before.button !== "Turn on computer use")
				wrong.push(`the card's button reads ${JSON.stringify(before.button)}`);
			if (!/Waiting for you/.test(before.status))
				wrong.push(
					`the card says ${JSON.stringify(before.status)} before the click`,
				);

			// One click turns computer use on.
			await app.c.eval(
				`document.querySelector('${CARD} button.plan-proposal-approve')?.click()`,
				false,
			);
			await waitUntil(
				async () => /On/.test((await cardState(app)).status),
				"the card to say it is on",
			).catch((error: Error) => wrong.push(error.message));

			// macOS has allowed nothing yet: each permission has its own Allow,
			// and the agent does not go on before both are there.
			const rows = () =>
				app.c.eval<string[]>(
					`[...document.querySelectorAll('${CARD} [data-permission]')].map(e => e.dataset.permission + ': ' + (e.querySelector('button')?.textContent ?? e.lastElementChild.textContent).trim())`,
					false,
				);
			const allow = async (what: string) => {
				writeFileSync(join(app.dir, "computer-allowed"), what);
				await app.c.eval("window.dispatchEvent(new Event('focus'))", false);
			};
			await waitUntil(
				async () =>
					(await rows()).join() === "accessibility: Allow,screen: Allow",
				"both permissions to allow",
			);
			await app.shot("computer-use-permissions");
			await allow("accessibility");
			await waitUntil(
				async () =>
					(await rows()).join() === "accessibility: Allowed,screen: Allow",
				"the first one allowed",
			);
			if (app.model.requestsFor(second).length)
				wrong.push("the agent went on before macOS allowed the screen");
			app.model.sent.add(second);
			await allow("accessibility screen");

			// It goes on by itself, with the desktop: the agent reads the app.
			await app.waitForReply(chatId, second, 90_000);
			const result = app.model.requestsFor(second).at(-1)?.lastToolResult ?? "";
			if (!/Effects panel/.test(result))
				wrong.push(
					`the agent did not get the app's state: ${result.slice(0, 200)}`,
				);
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{
			repos: ["video-app"],
			claudeCode: true,
			env: (dir) => ({
				...computerEnv("once")(dir),
				YTIMESY_DEV_COMPUTER_ALLOWED: join(dir, "computer-allowed"),
			}),
		},
	));

test("Always allow: asked once for an app, never again in any chat, listed in Settings, and asked again after Remove", () =>
	journey(
		context,
		"computer-use-always-allow",
		async (app) => {
			await app.addProjectFromFolder();
			const wrong: string[] = [];
			const first = "Look at Premiere in the first chat";
			const other = "Look at Premiere in a second chat";
			const again = "Look at Premiere once more after Remove";
			const turnOn = "Computer use is on, go on";
			app.model.script = (request) => {
				const looking = [first, other, again, turnOn].find((text) =>
					request.lastUser.includes(text),
				);
				if (!looking) return undefined;
				if (looking === first && request.toolsSince === 0)
					return {
						tool: {
							name: "request_computer_use",
							input: { reason: "Look at Premiere" },
						},
					};
				if (looking !== first && request.toolsSince === 0)
					return {
						tool: {
							name: "computer_get_app_state",
							input: { app: "Premiere Pro" },
						},
					};
				return undefined;
			};
			// With the switch off the model is offered the request tool and no desktop tool.
			const { chatId } = await app.startChat(first);
			await app.waitForReply(chatId, first, 90_000);
			const offered = app.model.requestsFor(first)[0]?.tools ?? [];
			if (!offered.includes("request_computer_use"))
				wrong.push(
					`the turn was not offered request_computer_use (${offered.join(", ")})`,
				);
			if (offered.includes("computer_list_apps"))
				wrong.push(
					"the turn was offered computer_list_apps with computer use off",
				);
			await waitUntil(async () => (await cardState(app)).shown, "the card");
			await app.c.eval(
				`document.querySelector('${CARD} button.plan-proposal-approve')?.click()`,
				false,
			);
			await waitUntil(
				async () => /On/.test((await cardState(app)).status),
				"computer use to turn on",
			);

			// First use: the person is asked, and answers "Always allow".
			app.model.script = (request) => {
				if (
					request.lastUser.includes(turnOn) ||
					request.lastUser.includes(again)
				)
					return request.toolsSince === 0
						? {
								tool: {
									name: "computer_get_app_state",
									input: { app: "Premiere Pro" },
								},
							}
						: undefined;
				if (request.lastUser.includes(other))
					return request.toolsSince === 0
						? {
								tool: {
									name: "computer_get_app_state",
									input: { app: "Premiere Pro" },
								},
							}
						: undefined;
				return undefined;
			};
			await app.send(turnOn);
			await app.waitForReply(chatId, turnOn, 90_000);
			const used = app.model.requestsFor(turnOn).at(-1)?.lastToolResult ?? "";
			if (!/Effects panel/.test(used))
				wrong.push(`the first use did not read the app: ${used.slice(0, 160)}`);
			if (questionsAsked(app) !== 1)
				wrong.push(
					`the first use asked ${questionsAsked(app)} times, not once`,
				);

			// A second chat: no question.
			const second = await app.startChat(other);
			await app.waitForReply(second.chatId, other, 90_000);
			const usedAgain =
				app.model.requestsFor(other).at(-1)?.lastToolResult ?? "";
			if (!/Effects panel/.test(usedAgain))
				wrong.push(
					`the second chat did not read the app: ${usedAgain.slice(0, 160)}`,
				);
			if (questionsAsked(app) !== 1)
				wrong.push(
					`the second chat asked again (${questionsAsked(app)} questions)`,
				);

			// Settings lists it, with Remove.
			await openComputerSettings(app);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-always-app="com.adobe.PremierePro"]'))`,
						false,
					),
				"Premiere Pro in the always allowed list",
			).catch((error: Error) => wrong.push(error.message));
			await app.c.eval(
				`document.querySelector('[data-always-app="com.adobe.PremierePro"] button')?.click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.querySelector('[data-always-app]')`,
						false,
					),
				"the app to leave the list",
			).catch((error: Error) => wrong.push(error.message));

			// After Remove the app is asked about again.
			await app.c.send("Input.dispatchKeyEvent", {
				type: "rawKeyDown",
				key: "Escape",
				code: "Escape",
				windowsVirtualKeyCode: 27,
			});
			await delay(500);
			await app.send(again);
			await app.waitForReply(second.chatId, again, 90_000);
			if (questionsAsked(app) !== 2)
				wrong.push(
					`after Remove the app was asked ${questionsAsked(app) - 1} more times, not once`,
				);
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{
			repos: ["video-app"],
			env: computerEnv("always"),
		},
	));
