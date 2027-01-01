import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { connectChatGptPlan, PICK_TERRA } from "../cloud-plan";
import { type Desktop, journey } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	MOVED,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	serverOf,
	YES,
} from "../move";
import { PLACE_STATE, type PlaceState, WebPage } from "../web";

const context = inject("e2e");

// Found 2026-12-22: after a chat moved to the cloud, its place toggle stayed on
// "This computer", and its row could disagree with it, until another chat was
// opened. The page read its place again at the right moment, but against a list
// of this computer's chats it had kept from before the move. A browser showing
// the chat went on reading the computer's old copy. And the turn that made the
// move ended only on the computer: the cloud chat stopped at the plan, and a
// browser that sent the "yes" went on saying it was working.

/** "Within a couple of seconds" of the server holding the chat. */
const SOON_MS = 2_500;
/** The page that did not send the "yes" follows the turn by its own reads, every 2 s. */
const FOLLOWS_MS = SOON_MS + 2_000;
/** Coming back to a tab reads its chat again once the last read is this old (the page's own rule). */
const TAB_READ_AGAIN_MS = 15_000;
const CLOUD = { mark: "machine", toggle: "machine" };
const HERE = { mark: "computer", toggle: "computer" };

type Shown = PlaceState & { model: string };
const SHOWN = (chatId: string) =>
	`({ ...${PLACE_STATE(chatId)}, model: (document.querySelector('#session-harness-select')?.textContent || '').trim() })`;
const inApp = (app: Desktop, chatId: string) => () =>
	app.c.eval<Shown>(SHOWN(chatId), false);
const inBrowser = (web: WebPage, chatId: string) => () =>
	web.page.evaluate(SHOWN(chatId)) as Promise<Shown>;

/** Every different state a page shows for `ms`, with when it first showed. */
async function watch(read: () => Promise<Shown>, ms: number) {
	const from = Date.now();
	const seen: (Shown & { at: number })[] = [];
	while (Date.now() - from < ms) {
		const now = await read();
		const last = seen.at(-1);
		if (
			!last ||
			last.mark !== now.mark ||
			last.toggle !== now.toggle ||
			last.model !== now.model
		)
			seen.push({ ...now, at: Date.now() - from });
		await delay(100);
	}
	return seen;
}

/** The page came to `place` in time (what `place` names, nothing else) and never went back. */
function expectSoon(
	seen: Awaited<ReturnType<typeof watch>>,
	place: Partial<typeof CLOUD>,
	where: string,
	ms = SOON_MS,
) {
	const shown = `${where}: ${JSON.stringify(seen)}`;
	expect(seen.at(-1), shown).toMatchObject(place);
	const there = (state: Shown) =>
		(Object.keys(place) as (keyof typeof CLOUD)[]).every(
			(key) => state[key] === place[key],
		);
	const lastElsewhere = seen.findLastIndex((state) => !there(state));
	expect(seen[lastElsewhere + 1]?.at, shown).toBeLessThan(ms);
}

/** The person comes back to the browser's tab. */
const lookAgain = (web: WebPage) =>
	web.page.evaluate(() => {
		for (const state of ["hidden", "visible"]) {
			Object.defineProperty(document, "visibilityState", {
				value: state,
				configurable: true,
			});
			window.dispatchEvent(new Event("visibilitychange"));
		}
	});

/** The closing message shows, and no row or turn still says it is working. */
const SAYS_MOVED = `document.body.innerText.includes(${JSON.stringify(MOVED)}) && !/Working on it/.test(document.body.innerText)`;

type Items = Awaited<ReturnType<Awaited<ReturnType<typeof serverOf>>["items"]>>;
/** The "yes" once, then the move's own call, then the closing message once. */
function expectMovingTurn(items: Items) {
	const at = (match: (item: Items[number]) => boolean) =>
		items.flatMap((item, index) => (match(item) ? [index] : []));
	const yes = at((item) => item.kind === "userMessage" && item.text === YES);
	const end = at((item) => Boolean(item.text?.includes(MOVED)));
	const shown = JSON.stringify(items.map((item) => [item.kind, item.text]));
	expect([yes.length, end.length], shown).toEqual([1, 1]);
	expect(end[0], shown).toBeGreaterThan((yes[0] as number) + 1);
}

// 2027-01-01: the server has no record of a New project's chat before the move,
// and the browser's row went on saying it ran on the computer for up to 20 s.
for (const [source, label, from, options, newProject] of [
	["claude-code", "Claude Code", "app", { claudeCode: true }, false],
	["anthropic", "an API key", "browser", {}, false],
	["anthropic", "an API key in a new project", "browser", {}, true],
] as const)
	test(`a chat on ${label}, moved to the cloud from the ${from}, says so in its toggle, its row and its composer within seconds, in the app and in a browser, without opening another chat`, () =>
		journey(
			context,
			`toggle-after-move-${source}${newProject ? "-new-project" : ""}`,
			async (app) => {
				const server = await serverOf(context);
				let web: WebPage | null = null;
				let undoPlan: (() => Promise<void>) | null = null;
				try {
					await readyToMove(app, server, "move-app");
					app.model.script = movingModel;
					// The person's plan is connected all along: its model is what the
					// composer can offer the moment the chat is in the cloud.
					undoPlan = await connectChatGptPlan(context, "gpt-6.1-terra");
					await app.reload();
					const first = "Say hello to the team";
					if (newProject) await app.addProjectFromFolder();
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					await app.waitForReply(chatId, first);
					// A chat that just started here: its row and its toggle say so.
					expectSoon(
						await watch(inApp(app, chatId), 3_000),
						HERE,
						"a new chat in the app",
					);
					web = await WebPage.open(context);
					await web.openComputerChat(chatId, first);
					const browser = inBrowser(web, chatId);
					await eventually(
						async () => (await browser()).toggle === "computer",
						"the browser shows the chat on the computer",
					);
					await clickPlace(app, "Cloud");
					await eventually(
						() =>
							app.c.eval<boolean>(
								`document.body.innerText.includes(${JSON.stringify(PLAN_SHOWN)})`,
								false,
							),
						"the plan in the chat",
					);
					await app.waitForState(chatId, "idle");
					const before = await inApp(app, chatId)();
					expect(before).toMatchObject(HERE);
					// The person says yes where they are: in the app, or in the browser.
					if (from === "app") await app.send(YES);
					else await (web as WebPage).send(YES);
					await eventually(() => moveQuestions(app).length, "the question");
					// The page has just read this computer's list (as it does every few
					// seconds): what it keeps of it names the chat as one that runs here.
					await app.c.eval(
						"window.dispatchEvent(new Event('ytimesy:local-entries-changed'))",
						false,
					);
					await delay(300);
					answerMove(app, true);
					await eventually(
						async () =>
							(await server.chat(chatId))?.place === "cloud" &&
							(await server.items(chatId)).length,
						"the chat on the server",
					);
					const [appSeen, webSeen] = await Promise.all([
						watch(inApp(app, chatId), 8_000),
						from === "browser"
							? watch(browser, 8_000)
							: // A tab nobody uses reads nothing: the person comes back to it.
								delay(TAB_READ_AGAIN_MS)
									.then(() => lookAgain(web as WebPage))
									.then(() => watch(browser, 8_000)),
					]);
					expectSoon(
						appSeen,
						CLOUD,
						"the app",
						from === "app" ? SOON_MS : FOLLOWS_MS,
					);
					// The computer's model does not run in the cloud: the composer let it go.
					expect(appSeen.at(-1)?.model).not.toBe(before.model);
					// The page that sent the "yes" shows its row as working, which carries no
					// place mark: there the toggle alone is asked for.
					expectSoon(
						webSeen,
						from === "browser" ? { toggle: "machine" } : CLOUD,
						"the browser",
					);
					expect(webSeen.at(-1)?.mark).not.toBe("computer");
					expect(webSeen.at(-1)?.model).not.toBe(before.model);
					// The turn that moved it is whole in the cloud, in order and once: the
					// "yes", the move and the closing message. Nothing says it still works.
					const whole = await eventually(async () => {
						const items = await server.items(chatId);
						return items.some((item) => item.text?.includes(MOVED)) && items;
					}, "the end of the moving turn on the server");
					expectMovingTurn(whole);
					await eventually(
						() => app.c.eval<boolean>(SAYS_MOVED, false),
						"the closing message in the app",
					);
					await eventually(
						() =>
							(web as WebPage).page.evaluate(SAYS_MOVED) as Promise<boolean>,
						"the closing message in the browser, no longer working",
						TAB_READ_AGAIN_MS,
					);
					// The page followed the chat to its new home (the pushed repository's
					// project; the server refuses it under the computer's): the next message
					// goes from the same page, with no reload.
					const page =
						from === "app"
							? <T>(code: string) => app.c.eval<T>(code, false)
							: <T>(code: string) =>
									(web as WebPage).page.evaluate(code) as Promise<T>;
					await eventually(
						() => page<boolean>(PICK_TERRA),
						"a cloud model to pick",
					);
					await delay(500);
					const next = "Now add a changelog";
					if (from === "app") await app.send(next);
					else await web.send(next);
					await eventually(
						async () =>
							(await server.items(chatId)).some((item) => item.text === next),
						"the next message on the server",
					);
					// After the moving turn, which is still there once.
					const items = await server.items(chatId);
					expectMovingTurn(items);
					expect(items.findIndex((item) => item.text === next)).toBeGreaterThan(
						items.findIndex((item) => item.text?.includes(MOVED)),
					);
				} catch (error) {
					await web?.keepEvidence(`toggle-after-move-${source}`);
					throw error;
				} finally {
					await undoPlan?.();
					await web?.close();
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));

for (const [source, label, options] of [
	["claude-code", "Claude Code", { claudeCode: true }],
	["anthropic", "an API key", {}],
] as const)
	test(`a chat on ${label} whose app quits right after the move, before the turn ended, has the rest of that turn in the cloud once the app is open again`, () =>
		journey(
			context,
			`move-then-quit-${source}`,
			async (app) => {
				const server = await serverOf(context);
				let closing = false;
				let web: WebPage | null = null;
				try {
					await readyToMove(app, server, "quit-app");
					// The move is made; the closing message never comes before the quit.
					app.model.script = (request) => {
						const answer = movingModel(request);
						if (!answer || !("text" in answer) || !answer.text?.includes(MOVED))
							return answer;
						closing = true;
						return { ...answer, until: new Promise(() => undefined) };
					};
					const first = "Say hello to the team";
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					await app.waitForReply(chatId, first);
					await clickPlace(app, "Cloud");
					await eventually(
						() =>
							app.c.eval<boolean>(
								`document.body.innerText.includes(${JSON.stringify(PLAN_SHOWN)})`,
								false,
							),
						"the plan in the chat",
					);
					await app.waitForState(chatId, "idle");
					// On a key the person says yes in a browser, which then waits for the
					// end of a turn whose computer is gone.
					if (source === "anthropic") {
						web = await WebPage.open(context);
						await web.openComputerChat(chatId, first);
						await web.send(YES);
					} else await app.send(YES);
					await eventually(() => moveQuestions(app).length, "the question");
					answerMove(app, true);
					await eventually(
						async () =>
							closing &&
							(await server.items(chatId)).length > 0 &&
							(await server.chat(chatId))?.place === "cloud",
						"the chat moved, its turn still running",
					);
					// The cloud already has the "yes" and runs nothing: whoever opens it
					// sees a clear state while this computer is away.
					const moved = await server.chat(chatId);
					expect(moved?.items.at(-1)).toMatchObject({
						kind: "userMessage",
						text: YES,
					});
					expect(moved?.turn_status).not.toBe("running");
					const page = web?.page;
					await app.whileClosed(async () => {
						if (!page) return;
						await eventually(
							() =>
								page.evaluate(
									`!/Working on it/.test(document.body.innerText) && !document.querySelector('button[aria-label="Stop"]') && ${PLACE_STATE(chatId)}.toggle === "machine"`,
								) as Promise<boolean>,
							"the browser no longer waiting for the computer",
							TAB_READ_AGAIN_MS,
						);
					});
					const items = await eventually(async () => {
						const now = await server.items(chatId);
						return now.at(-1)?.kind === "notice" && now;
					}, "the rest of the turn on the server");
					expect(
						items.filter(
							(item) => item.kind === "userMessage" && item.text === YES,
						),
					).toHaveLength(1);
					expect(
						items.filter((item) => item.kind === "dynamicToolCall").length,
						JSON.stringify(items.map((item) => item.kind)),
					).toBeGreaterThan(1);
					// The runner looks again every 15 s: nothing comes twice.
					await delay(17_000);
					expect(await server.items(chatId)).toEqual(items);
				} catch (error) {
					await web?.keepEvidence(`move-then-quit-${source}`);
					throw error;
				} finally {
					await web?.close();
					await server.close();
				}
			},
			{ repos: ["quit-app"], ...options, env: moveQuestionEnv },
		));
