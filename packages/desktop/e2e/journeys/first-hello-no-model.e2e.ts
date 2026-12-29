// A new person on a Mac where no model works yet (no Claude Code, or one that
// is signed out): the app offers this computer's own ways in, never a line
// asking for a choice that cannot be made, and the message goes by itself.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_SIGNED_OUT_FILE,
	type Desktop,
	FAKE_KEY,
	journey,
	pairBaseProfile,
	press,
} from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");
const MESSAGE = "Add a changelog";
const card = (label: string) =>
	`[...document.querySelectorAll('section[aria-label="Choose a model"]')].some(e => e.getClientRects().length && e.textContent.includes(${JSON.stringify(label)}))`;
const alerts = (app: Desktop) =>
	app.c.eval<string[]>(
		"[...document.querySelectorAll('[role=alert]')].filter(e => e.getClientRects().length).map(e => e.innerText)",
		false,
	);

let profile: Promise<string> | undefined;
function newPerson() {
	profile ??= (async () => {
		const path = join(context.root, "no-model-profile");
		await pairBaseProfile(context, path, context.cookieNew, { key: false });
		return path;
	})();
	return profile;
}

const shows = (app: Desktop, expression: string) =>
	waitUntil(() => app.c.eval<boolean>(expression, false), expression);

async function firstMessage(app: Desktop, claudeLine: string) {
	await shows(app, card("Set up a model on this computer"));
	await app.shot("hello");
	app.model.sent.add(MESSAGE);
	await app.typeInComposer(MESSAGE);
	await app.c.eval(
		"document.querySelector('.first-hello .first-hello-desktop .first-hello-primary').click()",
		false,
	);
	await shows(app, "!document.querySelector('.first-hello')");
	await press(app.c, { key: "Enter", code: "Enter", vk: 13 });
	await shows(app, card(claudeLine));
	await app.shot("folder-open");
	expect(await alerts(app)).toEqual([]);
	expect(await app.c.eval(card("Paste setup token"), false)).toBe(false);
	// A model starts working here: the kept message goes, with no second Enter.
	await app.c.eval(
		`window.ytimesyDesktop.local.setModelKey('anthropic', '${FAKE_KEY}')`,
	);
	const threads = async () =>
		(await app.chats()).filter((chat) => chat.role !== "y2");
	await waitUntil(
		async () => (await threads()).length === 1,
		"the chat starts",
	);
	await app.waitForReply((await threads())[0]?.id as string, MESSAGE);
	await app.shot("answered");
}

test("a first message with no Claude Code on the Mac", async () =>
	journey(
		{ ...context, baseProfile: await newPerson() },
		"first-hello-no-model",
		(app) => firstMessage(app, "Use your Claude plan"),
		{
			repos: ["shop-app"],
			env: (dir) => ({ YTIMESY_CLAUDE_BIN: join(dir, "nowhere", "claude") }),
		},
	));

test("a first message with Claude Code signed out", async () =>
	journey(
		{ ...context, baseProfile: await newPerson() },
		"first-hello-claude-signed-out",
		(app) => firstMessage(app, "Claude Code: sign in"),
		{
			repos: ["shop-app"],
			claudeCode: true,
			env: (dir) => {
				writeFileSync(join(dir, "home", CLAUDE_SIGNED_OUT_FILE), "");
				return {};
			},
		},
	));
