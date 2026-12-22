import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { NEXT_SUGGESTION_PROMPT } from "../../../../src/domain/next-suggestion";
import { CLAUDE_SUGGESTION, type Desktop, journey } from "../harness";

const context = inject("e2e");

const BOX = `[...document.querySelectorAll('.session-composer textarea')].find(e => e.offsetParent)`;
const GREY = `document.querySelector('.composer-suggestion > span')?.textContent ?? null`;
const SWITCH = `document.querySelector('[role=switch][aria-label="Suggest next message"]')`;

const suggestion = (app: Desktop) => app.c.eval<string | null>(GREY, false);
const draft = (app: Desktop) => app.c.eval<string>(`${BOX}.value`, false);

async function until(what: string, check: () => Promise<boolean>) {
	const end = Date.now() + 30_000;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw ${what}`);
		await delay(300);
	}
}

async function pressTab(app: Desktop) {
	await app.c.eval(`${BOX}.focus()`, false);
	for (const type of ["keyDown", "keyUp"])
		await app.c.send("Input.dispatchKeyEvent", {
			type,
			key: "Tab",
			code: "Tab",
			windowsVirtualKeyCode: 9,
		});
	await delay(300);
}

async function turnSuggestionsOff(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
		false,
	);
	const TAB = `[...document.querySelectorAll('.settings-nav button')].find(e => e.textContent.trim() === 'Chat')`;
	await until("the Chat settings", () =>
		app.c.eval<boolean>(`Boolean(${TAB})`, false),
	);
	expect(
		await app.c.eval<boolean>(`Boolean(${SWITCH})`, false),
		"not under Account",
	).toBe(false);
	await app.c.eval(`${TAB}.click()`, false);
	await until("the setting", () =>
		app.c.eval<boolean>(`Boolean(${SWITCH})`, false),
	);
	expect(
		await app.c.eval<string>(`${SWITCH}.getAttribute('aria-checked')`, false),
		"on by default",
	).toBe("true");
	await app.c.eval(`${SWITCH}.click()`, false);
	await delay(300);
	await app.reload();
}

const asked = (app: Desktop) =>
	app.model.requests.filter((request) =>
		request.lastUser.includes(NEXT_SUGGESTION_PROMPT),
	).length;

for (const source of ["anthropic", "claude-code"] as const) {
	const route = source === "anthropic" ? "a key" : "Claude Code";
	const predicted =
		source === "anthropic" ? "Add a test for it" : CLAUDE_SUGGESTION;

	test(`a chat on this computer (${route}): after a reply the box suggests the next message, Tab takes it without sending, and none shows with the setting off`, () =>
		journey(
			context,
			`next-suggestion-${source}`,
			async (app) => {
				app.model.script = (request) =>
					(request.lastUser.includes(NEXT_SUGGESTION_PROMPT)
						? { text: "Add a test for it" }
						: undefined) as { text: string };
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");
				await until(
					"the suggestion",
					async () => (await suggestion(app)) === predicted,
				);
				await app.shot(`next-suggestion-${source}`);

				// A mod that colours the placeholder must not bring it back under the suggestion.
				const styles = join(app.profile, "mods", "styles");
				mkdirSync(styles, { recursive: true });
				writeFileSync(
					join(styles, "placeholder.css"),
					'[data-control="composer-input"]::placeholder { color: rgb(1, 2, 3) !important; opacity: 1; }',
				);
				const placeholder = (property: "color" | "opacity") =>
					app.c.eval<string>(
						`getComputedStyle(${BOX}, "::placeholder").${property}`,
						false,
					);
				await until(
					"the mod's placeholder colour",
					async () => (await placeholder("color")) === "rgb(1, 2, 3)",
				);
				expect(await suggestion(app)).toBe(predicted);
				expect(await placeholder("opacity"), "still hidden").toBe("0");
				expect(await draft(app), "grey text is not a draft").toBe("");

				await pressTab(app);
				expect(await draft(app)).toBe(predicted);
				expect(await suggestion(app)).toBeNull();
				expect(
					app.model.requestsFor(predicted),
					"taken, not sent",
				).toHaveLength(0);

				await app.clearComposer();
				expect(await suggestion(app), "typing dismissed it").toBeNull();

				await turnSuggestionsOff(app);
				await app.openThread(chatId);
				const before = asked(app);
				await app.send("Anything else?");
				await app.waitForReply(chatId, "Anything else?");
				await delay(3000);
				expect(await suggestion(app), "off").toBeNull();
				expect(asked(app), "no request with the setting off").toBe(before);
				expect((await app.problems()).pageErrors).toEqual([]);
			},
			{ repos: ["notes-app"], claudeCode: source === "claude-code" },
		));
}
