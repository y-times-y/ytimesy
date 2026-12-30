import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile, press } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// A new person signs in and is in the app at once: no setup steps. The app
// speaks first, one press carries on their own work, and a message sent
// before there is a project goes by itself once there is one.

let profile: Promise<string> | undefined;
/** The app of someone who just signed up, paired once for this file. */
function newPersonsApp() {
	profile ??= (async () => {
		const path = join(context.root, "new-person-profile");
		await pairBaseProfile(context, path, context.cookieNew);
		return path;
	})();
	return profile;
}

const SHOWN = (selector: string) =>
	`[...document.querySelectorAll(${JSON.stringify(selector)})].filter(e => e.getClientRects().length).map(e => e.textContent.trim())`;
const pressable = (name: string) =>
	`[...document.querySelectorAll('button')].some(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(name)})`;
const pressed = (name: string) =>
	`(() => { const b = [...document.querySelectorAll('button')].find(e => e.getClientRects().length && e.textContent.trim() === ${JSON.stringify(name)}); b?.click(); return Boolean(b); })()`;

/** The person's chats: a project's Super agent has one of its own. */
const threads = async (app: Desktop) =>
	(await app.chats()).filter((chat) => chat.role !== "y2");

const hello = (app: Desktop) =>
	app.c.eval<string>(
		"document.querySelector('.first-hello h2')?.innerText.replace(/\\s+/g, ' ').trim() ?? ''",
		false,
	);

test("a new person with a coding session on this computer carries on with one press", async () => {
	await journey(
		{ ...context, baseProfile: await newPersonsApp() },
		"first-hello-carry-on",
		async (app) => {
			await waitUntil(
				async () => (await hello(app)).includes("Fix the flaky login test"),
				"the app names the work they were on",
			);
			expect(await hello(app)).toMatch(/^Hi Maya\. You were last working on/);
			expect(
				await app.c.eval(SHOWN(".y-squared-suggestion, .setup-card"), false),
				"no suggestions and no setup card",
			).toEqual([]);
			await app.shot("first-hello");

			app.model.sent.add("Carry on from where we stopped.");
			expect(await app.c.eval(pressed("Carry on"), false)).toBe(true);
			await waitUntil(
				async () => (await threads(app)).length === 1,
				"the session became a chat",
			);
			const chat = (await threads(app))[0];
			await app.waitForReply(
				chat?.id as string,
				"Carry on from where we stopped.",
			);
			const history = await app.history();
			expect(history[0]?.text).toContain("Fix the flaky login test");
			await app.shot("carried-on");
		},
		{
			repos: ["web-app"],
			sessions: [
				{
					id: "first-hello-1",
					repo: "web-app",
					firstMessage: "Fix the flaky login test",
				},
			],
		},
	);
});

test("a new person brings their sessions in and continues one", async () => {
	await journey(
		{ ...context, baseProfile: await newPersonsApp() },
		"first-hello-bring-in",
		async (app) => {
			await app.openSidebar();
			await waitUntil(
				() => app.c.eval<boolean>(pressable("Bring it in"), false),
				"the sidebar offers the chats on this computer",
			);
			await app.shot("sessions-found");
			expect(await app.c.eval(pressed("Bring it in"), false)).toBe(true);
			await waitUntil(
				async () => (await threads(app)).length === 1,
				"the session became a chat",
			);
			await waitUntil(
				async () =>
					!(await app.c.eval<boolean>(pressable("Bring it in"), false)),
				"the offer is gone once used",
			);
			await app.shot("sessions-brought-in");
			const chat = (await threads(app))[0];
			await app.openThread(chat?.id as string);
			await app.send("Now run it ten times");
			await app.waitForReply(chat?.id as string, "Now run it ten times");
		},
		{
			repos: ["web-app"],
			sessions: [
				{
					id: "first-hello-2",
					repo: "web-app",
					firstMessage: "Fix the flaky login test",
				},
			],
		},
	);
});

test("a task sent before there is a project waits, and goes by itself once a folder is open", async () => {
	await journey(
		{ ...context, baseProfile: await newPersonsApp() },
		"first-hello-task-first",
		async (app) => {
			await waitUntil(
				async () => (await hello(app)) === "What should we work on?",
				"the hello",
			);
			app.model.sent.add("Add a changelog");
			await app.typeInComposer("Add a changelog");
			await press(app.c, { key: "Enter", code: "Enter", vk: 13 });
			await waitUntil(
				async () =>
					(await hello(app)) === "Open a folder and I’ll start on it.",
				"the hello says what the message waits for",
			);
			await app.shot("task-waits");
			await app.c.eval(
				"document.querySelector('.first-hello .open-folder, .first-hello .first-hello-desktop .first-hello-primary')?.click()",
				false,
			);
			await waitUntil(
				async () => (await threads(app)).length === 1,
				"the message started a chat",
			);
			const chat = (await threads(app))[0];
			await app.waitForReply(chat?.id as string, "Add a changelog");
			expect(
				(await app.history()).filter((m) => m.role === "user"),
				"sent once",
			).toHaveLength(1);
		},
		{ repos: ["shop-app"] },
	);
});

test("in the first chat a person asks the app to change, and an agent takes it", () =>
	journey(
		context,
		"first-hello-change-app",
		async (app) => {
			await app.addProjectFromFolder();
			// What seeing the hello leaves behind (first-chat-card.ts).
			await app.c.eval(
				"localStorage.setItem('ytimesy.first-chat-card', 'waiting')",
				false,
			);
			const chat = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForReply(chat.chatId, "Write the release notes");
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						"document.querySelector('.change-app h2')?.textContent === 'This app changes when you ask'",
						false,
					),
				"the card is under the first answer",
			);
			await app.shot("change-app-card");
			await app.c.eval("document.querySelector('.change-app input').focus()");
			await app.c.send("Input.insertText", { text: "Make the text bigger" });
			app.model.sent.add("Make the text bigger");
			expect(await app.c.eval(pressed("Change it"), false)).toBe(true);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						"[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes('Echo: Make the text bigger'))",
						false,
					),
				"an agent answers the change",
			);
			expect(await app.path()).not.toBe(`/thread/${chat.chatId}`);
		},
		{ repos: ["shop-app"] },
	));
