import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// In a browser, a new chat on a paired computer shows under an id the page
// made until the computer answers with the chat's own. The person types the
// next message the moment the first is sent: every letter stays in the box, in
// order, with focus kept, and both messages run once, in the one new chat.
const FIRST = "Start the docs site";
const NEXT = "typed while it opens";
const BOX = `document.querySelector('textarea')`;

/** What the box holds, whether it has the focus, and whether it is still the same box. */
const look = (web: WebPage) =>
	web.page.evaluate(
		`(() => { const box = ${BOX}; return { value: box?.value ?? "(no box)", focus: Boolean(box) && document.activeElement === box, path: location.pathname }; })()`,
	) as Promise<{ value: string; focus: boolean; path: string }>;

async function newChatInBrowser(app: Desktop) {
	await app.addProjectFromFolder();
	const old = await app.startChat("Write the release notes", {
		folder: "shop-app",
	});
	await app.waitForReply(old.chatId, "Write the release notes");
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	await db.query("update local_device set remote_starts = true");
	await db.end();
	const web = await WebPage.open(context);
	await web.openThread(old.chatId);
	await web.newChat();
	const place = await web.until(
		() => web.composerPlace(),
		(shown) => shown.folder.includes("shop-app"),
	);
	expect(place.ok, `the computer's folder: ${JSON.stringify(place.last)}`).toBe(
		true,
	);
	return { web, old: old.chatId };
}

/** The first message sent, then the next typed letter by letter; what went wrong at which letter. */
async function sendAndTypeOn(web: WebPage) {
	const box = web.page.locator("textarea").first();
	await box.click();
	await box.fill(FIRST);
	const cdp = await web.page.context().newCDPSession(web.page);
	await cdp.send("Emulation.setCPUThrottlingRate", { rate: 4 });
	await box.press("Enter");
	const wrong: string[] = [];
	let typed = "";
	for (const letter of NEXT) {
		await web.page.keyboard.type(letter);
		typed += letter;
		const now = await look(web);
		if (now.value !== typed || !now.focus)
			wrong.push(`after ${JSON.stringify(typed)}: ${JSON.stringify(now)}`);
		await delay(50);
	}
	return {
		wrong,
		fast: () => cdp.send("Emulation.setCPUThrottlingRate", { rate: 1 }),
	};
}

for (const { name, slow, enter } of [
	{ name: "answers at once", slow: false, enter: false },
	{ name: "answers late", slow: true, enter: false },
	{ name: "answers after the next Enter", slow: true, enter: true },
])
	test(
		`in a browser, typing on after the first Enter of a new chat on a computer that ${name} loses nothing`,
		() =>
			journey(
				context,
				`web-new-chat-typing-${name.replaceAll(" ", "-")}`,
				async (app) => {
					const { web, old } = await newChatInBrowser(app);
					try {
						app.model.sent.add(FIRST);
						app.model.sent.add(NEXT);
						const release = app.model.hold(FIRST);
						// The app stands still for some seconds: a busy computer.
						const still = slow
							? app.whileAppPaused("", enter ? 6000 : 3000)
							: null;
						if (still) await delay(200);
						const { wrong, fast } = await sendAndTypeOn(web);
						if (enter) await web.page.keyboard.press("Enter");
						await still;
						await delay(4000);
						await fast();
						const now = await look(web);
						console.log(
							`[e2e] ${name}: ${JSON.stringify({ wrong, now, toasts: await web.toasts() })}`,
						);
						expect(wrong, "every letter stays, in order, focus kept").toEqual(
							[],
						);
						expect(now.focus, "focus once the chat is open").toBe(true);
						expect(now.value, "the box once the chat is open").toBe(
							enter ? "" : NEXT,
						);
						if (!enter) await web.page.keyboard.press("Enter");
						release();
						expect(await web.shows(`Echo: ${NEXT}`), "the reply").toBe(true);
						const made = (await app.chats()).filter(
							(chat) => chat.id !== old && chat.role !== "y2",
						);
						expect(
							made.map((chat) => chat.title),
							"one new chat on the computer",
						).toEqual([FIRST]);
						expect(web.path(), "the chat on screen").toBe(
							`/thread/${made[0]?.id}`,
						);
						expect(
							await web.userMessages(),
							"both messages, once each, in order",
						).toEqual([FIRST, NEXT]);
						expect(app.model.requestsFor(FIRST), "sent once").toHaveLength(1);
						expect(app.model.requestsFor(NEXT), "sent once").toHaveLength(1);
						// The letters went with the chat: the next new chat's box is empty.
						await web.newChat();
						expect((await look(web)).value, "the next new chat's box").toBe("");
						expect(await web.problems(), "nothing went wrong").toEqual({
							toasts: [],
							pageErrors: [],
							models: [],
							places: [],
						});
					} catch (error) {
						await web.keepEvidence(`web-new-chat-typing-${name}`);
						throw error;
					} finally {
						await web.close();
					}
				},
				{ repos: ["shop-app"] },
			),
		180_000,
	);

// The person opened another chat while the computer was still making the new
// one: the page took them back, and what they typed next went to the new chat.
test(
	"in a browser, a chat opened while a computer still makes the new one stays open and takes what is typed",
	() =>
		journey(
			context,
			"web-new-chat-typing-elsewhere",
			async (app) => {
				const { web, old } = await newChatInBrowser(app);
				try {
					for (const text of [FIRST, NEXT]) app.model.sent.add(text);
					const still = app.whileAppPaused("", 6000);
					await delay(200);
					const box = web.page.locator("textarea").first();
					await box.fill(FIRST);
					await box.press("Enter");
					await delay(500);
					await web.page
						.locator(
							`li.sidebar-chat-row[data-chat-id="${old}"] button.sidebar-chat`,
						)
						.first()
						.click();
					await web.page.waitForURL((url) => url.pathname.endsWith(old));
					await box.click();
					await web.page.keyboard.type("typed ");
					await still;
					await delay(5000);
					expect(web.path(), "the chat the person opened").toBe(
						`/thread/${old}`,
					);
					await web.page.keyboard.type("while it opens");
					expect((await look(web)).value, "the box").toBe(NEXT);
					await web.page.keyboard.press("Enter");
					expect(await web.shows(`Echo: ${NEXT}`), "the reply").toBe(true);
					expect(web.path()).toBe(`/thread/${old}`);
					expect(app.model.requestsFor(FIRST), "sent once").toHaveLength(1);
					const made = (await app.chats()).filter((chat) => chat.role !== "y2");
					expect(made.map((chat) => chat.title).sort()).toEqual([
						FIRST,
						"Write the release notes",
					]);
				} catch (error) {
					await web.keepEvidence("web-new-chat-typing-elsewhere");
					throw error;
				} finally {
					await web.close();
				}
			},
			{ repos: ["shop-app"] },
		),
	180_000,
);
