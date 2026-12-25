import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { seedChats } from "../many-chats";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's asks of 2026-12-12: a person's Mac looks and works the same in
// the web app as in the desktop app. The desktop app (hidden, paired to the
// local stack, scripted model) holds the chats; a browser tab of the web app,
// signed in as the same person, reads and drives them live through the
// computer's DeviceHub.

/**
 * Runs a journey with the app and a browser tab of the same person; both are
 * kept as evidence on a failure. Every journey also ends with nothing wrong
 * on the page: no error toast on the way (it fades in seconds, so the tab
 * records each one), no uncaught page error after load, and each chat opened
 * shows the same composer model every time (web.ts; the app's own checks are
 * harness.ts's). A journey that expects a refusal names its words in `expected`.
 */
function withWeb(
	name: string,
	body: (app: Desktop, web: () => Promise<WebPage>) => Promise<void>,
	options: { readonly expected?: readonly RegExp[] } = {},
) {
	return journey(
		context,
		name,
		async (app) => {
			let web: WebPage | null = null;
			try {
				await body(app, async () => {
					web ??= await WebPage.open(context);
					return web;
				});
				const opened = web as WebPage | null;
				if (opened)
					expect(
						await opened.problems(options.expected),
						"nothing went wrong on the page",
					).toEqual({ toasts: [], pageErrors: [], models: [], places: [] });
			} catch (error) {
				await (web as WebPage | null)?.keepEvidence(name);
				throw error;
			} finally {
				await (web as WebPage | null)?.close();
			}
		},
		{ repos: ["shop-app"] },
	);
}

/** A project on the computer with one finished chat in it. */
async function projectWithChat(app: Desktop, text: string) {
	const project = await app.addProjectFromFolder();
	const chat = await app.startChat(text, { folder: "shop-app" });
	await app.waitForReply(chat.chatId, text);
	return { project, chatId: chat.chatId };
}

test("the web lists a chat of the computer as the same thread row, in the same group, as the app on it", () =>
	withWeb("web-same-rows", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		// The app's row once its turn has settled there (the open chat shows its end a moment later).
		let inApp = await app.row(chatId);
		for (let i = 0; i < 40 && inApp?.group !== "done"; i++) {
			await delay(500);
			inApp = await app.row(chatId);
		}
		expect(inApp, "the app lists its own chat").not.toBeNull();
		const web = await open();
		const inWeb = await web.row(chatId);
		expect(inWeb, "the browser lists the chat as a thread row").not.toBeNull();
		expect(inWeb?.group).toBe(inApp?.group);
		expect(inWeb?.title).toBe(inApp?.title);
		expect(inWeb?.project).toBe("shop-app");
		expect(inWeb?.marks).toContain("computer");
	}));

test("the web opens a chat of the computer, sees its transcript, and a message sent there runs on the computer, live", () =>
	withWeb("web-open-and-send", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		const web = await open();
		await web.openThread(chatId);
		expect(
			await web.shows("Echo: Write the release notes"),
			"the transcript read from the computer",
		).toBe(true);
		// A turn that keeps running: the browser shows it working, then its reply.
		const release = app.model.hold("Add a changelog");
		app.model.sent.add("Add a changelog");
		await web.send("Add a changelog");
		await app.waitForState(chatId, "running", 30_000);
		const working = await web.until(
			() => web.row(chatId, 1000),
			(row) => row?.group === "working",
			30_000,
		);
		expect(working.last?.group, "the row moves to Working while it runs").toBe(
			"working",
		);
		release();
		expect(await web.shows("Echo: Add a changelog")).toBe(true);
		await app.waitForState(chatId, "idle", 30_000);
		// The message is in the computer's own copy of the chat (nothing of it is on the server).
		expect(
			await app.c.eval<boolean>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(chatId)} }).then(p => p.local && p.items.some(i => String(i.text ?? '').includes('Add a changelog')))`,
			),
		).toBe(true);
	}));

test("the web lists the computer's projects with their Super agents, and each project's chats under it, as the app does", () =>
	withWeb("web-projects", async (app, open) => {
		const { project, chatId } = await projectWithChat(
			app,
			"Write the release notes",
		);
		const web = await open();
		const superAgent = await web.until(
			() => web.superAgentRows(),
			(rows) =>
				rows.some((row) => row.projectId === project.id && !row.pending),
			60_000,
		);
		expect(
			superAgent.ok,
			`the project's Super agent row in the browser: ${JSON.stringify(superAgent.last)}`,
		).toBe(true);
		expect(
			superAgent.last?.find((row) => row.projectId === project.id)?.text,
		).toContain("shop-app");
		// The chat is listed under the project (not only under its folder's name), as in the app.
		const inWeb = await web.row(chatId);
		const inApp = await app.row(chatId);
		expect(inWeb?.project).toBe(inApp?.project);
		expect(inWeb?.marks).toEqual(inApp?.marks);
		const filter = await web.page
			.locator(".sidebar-thread-filter")
			.first()
			.innerText()
			.catch(() => "");
		expect(filter).not.toBe("");
		// The Super agent is never a thread row.
		const y2ChatId = superAgent.last?.find(
			(row) => row.projectId === project.id,
		)?.chatId;
		expect(y2ChatId).toBeTruthy();
		expect(await web.row(y2ChatId as string, 2000)).toBeNull();
		// The two sidebars side by side, for a person to compare (E2E_SHOTS).
		await app.shot("sidebar-desktop");
		await web.shot("sidebar-web", process.env.E2E_SHOTS);
	}));

test("from the web, a person opens a project's Super agent running on the computer and talks to it: its threads tool lists the project's threads", () =>
	withWeb("web-super-agent", async (app, open) => {
		const { project, chatId: done } = await projectWithChat(
			app,
			"Write the release notes",
		);
		const release = app.model.hold("Migrate the database");
		const running = await app.startChat("Migrate the database", {
			folder: "shop-app",
		});
		await app.waitForState(running.chatId, "running", 30_000);
		// The Super agent's model asks its `threads` tool once, then answers.
		app.model.script = (request) =>
			request.lastUser.includes("What is going on")
				? request.toolsSince === 0
					? { tool: { name: "threads", input: {} } }
					: { text: "Super agent: here is the project." }
				: undefined;
		const web = await open();
		await web.openSuperAgent(project.id);
		app.model.sent.add("What is going on in this project?");
		await web.send("What is going on in this project?");
		const answered = await web.shows("Super agent: here is the project.");
		const listing =
			app.model.requests.find(
				(r) => r.lastUser.includes("What is going on") && r.sawToolResult,
			)?.lastToolResult ?? "";
		release();
		expect(answered, "the Super agent's answer, live in the browser").toBe(
			true,
		);
		const line = (id: string) =>
			listing.split("\n").find((l) => l.includes(`(id ${id})`)) ?? "";
		expect(
			line(done),
			`the listing names the finished thread: ${listing}`,
		).not.toBe("");
		expect(line(running.chatId)).toContain("[working]");
		// It ran on the computer, as the project's Super agent.
		const y2 = (await app.projects()).find(
			(p) => p.id === project.id,
		)?.y2ChatId;
		expect(web.path()).toBe(`/thread/${y2}`);
	}));

test("from the web, a person starts a new chat in a project of the computer, on a model of the computer's own list: it runs there and answers live", () =>
	withWeb("web-new-chat", async (app, open) => {
		const { project, chatId } = await projectWithChat(
			app,
			"Write the release notes",
		);
		const first = app.model.requestsFor("Write the release notes")[0]?.model;
		const appModels = await app.modelChoices();
		// The person lets their other devices start chats on this computer (Settings there).
		const db = new pg.Client({ connectionString: context.databaseUrl });
		await db.connect();
		await db.query("update local_device set remote_starts = true");
		await db.end();
		const web = await open();
		// They open a chat of the project, then "+": a new chat in that project.
		await web.openThread(chatId);
		await web.newChat();
		const place = await web.until(
			() => web.composerPlace(),
			(shown) => shown.folder.includes("shop-app"),
			30_000,
		);
		expect(
			place.last?.folder,
			`the new chat starts in the project's folder: ${JSON.stringify(place.last)}`,
		).toContain("shop-app");
		expect(await web.modelChoices()).toEqual(appModels);
		const chosen = await web.pickModel(1);
		expect(chosen).toBe(appModels[1]);
		app.model.sent.add("Start the docs site");
		await web.send("Start the docs site");
		expect(
			await web.shows("Echo: Start the docs site"),
			"the reply, live in the browser",
		).toBe(true);
		// It is a chat of the project on the computer, on the model chosen in the browser.
		const made = (await app.chats()).find((chat) =>
			(chat.title ?? "").includes("Start the docs site"),
		);
		expect(made?.projectId).toBe(project.id);
		const used = app.model.requestsFor("Start the docs site")[0]?.model;
		expect(used).toBeTruthy();
		expect(used).not.toBe(first);
		expect(web.path()).toBe(`/thread/${made?.id}`);
		// Nothing went wrong on the way: no error toast (a computer's project has
		// no server draft to remove; "Couldn't delete the chat." showed here once).
		expect(
			await web.shows("Couldn't delete the chat.", 3_000),
			"no error toast after starting the chat",
		).toBe(false);
		// The chat keeps the model picked in the browser: a follow-up from the
		// browser, after a reload, still goes on it, and the composer names it.
		await app.waitForState(made?.id as string, "idle", 30_000);
		await web.reload();
		const shown = await web.until(
			() => web.composerModel(),
			(label) => label.includes(chosen),
			30_000,
		);
		expect(shown.last, "the composer names the chat's model").toContain(chosen);
		app.model.sent.add("Add a search box");
		await web.send("Add a search box");
		expect(await web.shows("Echo: Add a search box")).toBe(true);
		expect(app.model.requestsFor("Add a search box")[0]?.model).toBe(used);
	}));

async function remoteStarts(on: boolean) {
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	await db.query("update local_device set remote_starts = $1", [on]);
	await db.end();
}

test("from the web, a person stops a turn running on the computer: it stops there and the row leaves Working", () =>
	withWeb("web-stop", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		const web = await open();
		await web.openThread(chatId);
		const release = app.model.hold("Refactor the cart");
		app.model.sent.add("Refactor the cart");
		await web.send("Refactor the cart");
		await app.waitForState(chatId, "running", 30_000);
		await web.page
			.locator('button[aria-label="Stop"]')
			.first()
			.click({ timeout: 20_000 });
		const stopped = await web.until(
			async () =>
				(await app.chats()).find((chat) => chat.id === chatId)?.state ?? "",
			(state) => state !== "running",
			20_000,
		);
		release();
		expect(stopped.last, "the turn stopped on the computer").not.toBe(
			"running",
		);
		const row = await web.until(
			() => web.row(chatId, 1000),
			(found) => found?.group !== "working",
			20_000,
		);
		expect(row.last?.group, "the row leaves Working").not.toBe("working");
		expect(
			await web.shows("Echo: Refactor the cart", 3000),
			"no reply after the stop",
		).toBe(false);
	}));

test("the web page is reloaded while a chat on the computer runs: it shows it working again, then its reply", () =>
	withWeb("web-reload-running", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		const web = await open();
		await web.openThread(chatId);
		const release = app.model.hold("Write the migration");
		app.model.sent.add("Write the migration");
		await web.send("Write the migration");
		await app.waitForState(chatId, "running", 30_000);
		await web.reload();
		expect(web.path(), "the reload keeps the chat open").toBe(
			`/thread/${chatId}`,
		);
		const working = await web.until(
			() => web.row(chatId, 1000),
			(row) => row?.group === "working",
			30_000,
		);
		expect(working.last?.group, "Working after the reload").toBe("working");
		expect(
			await web.shows("Write the migration", 30_000),
			"the running turn's message after the reload",
		).toBe(true);
		release();
		expect(
			await web.shows("Echo: Write the migration"),
			"the reply arrives after the reload",
		).toBe(true);
	}));

// The server has no record of such a chat: its answer names none. Late, it took
// the chat away under the person, and the composer started over.
test("from the web, a model and a text chosen in a new chat of the computer's project stay when the server's answer about it is late", () =>
	withWeb("web-new-chat-late", async (app, open) => {
		const { project, chatId } = await projectWithChat(
			app,
			"Write the release notes",
		);
		// The person lets their other devices start chats on this computer.
		const db = new pg.Client({ connectionString: context.databaseUrl });
		await db.connect();
		await db.query("update local_device set remote_starts = true");
		await db.end();
		const web = await open();
		await web.openThread(chatId);
		const before = web.path();
		let release: () => void = () => undefined;
		const released = new Promise<void>((done) => {
			release = done;
		});
		let held = 0;
		// Each request about the new chat waits (the chat's id is in the address by then).
		await web.page.route("**/*", async (route) => {
			const asked = decodeURIComponent(
				`${route.request().url()} ${route.request().postData() ?? ""}`,
			);
			const made = web.path().split("/thread/")[1];
			if (web.path() !== before && made && asked.includes(made)) {
				held++;
				await released;
			}
			await route.continue().catch(() => undefined);
		});
		await web.newChat();
		const chosen = await web.pickModel(1);
		const box = web.page.locator("textarea").first();
		await box.fill("Start the docs site");
		release();
		await delay(3000);
		expect(held, "reads about the new chat were late").toBeGreaterThan(0);
		expect(await web.composerModel(), "the model").toContain(chosen);
		expect(await box.inputValue(), "the text").toBe("Start the docs site");
		expect((await web.composerPlace()).folder).toContain(project.name);
	}));

test("new chats from other devices are off on the computer: a new chat from the web is refused in plain words and nothing starts; a follow-up in an existing chat still runs", () =>
	withWeb(
		"web-remote-starts-off",
		async (app, open) => {
			const { chatId } = await projectWithChat(app, "Write the release notes");
			await remoteStarts(false);
			const web = await open();
			await web.openThread(chatId);
			await web.newChat();
			app.model.sent.add("Start the docs site");
			await web.send("Start the docs site");
			expect(
				await web.shows(
					"New chats from other devices are off on this computer",
				),
				"the refusal, in plain words",
			).toBe(true);
			await delay(3000);
			expect(app.model.requestsFor("Start the docs site")).toEqual([]);
			expect(
				(await app.chats()).some((chat) =>
					(chat.title ?? "").includes("Start the docs site"),
				),
			).toBe(false);
			// A message in a chat that already lives there is not a new chat.
			await web.openThread(chatId);
			app.model.sent.add("Add a changelog");
			await web.send("Add a changelog");
			expect(await web.shows("Echo: Add a changelog")).toBe(true);
		},
		{ expected: [/New chats from other devices are off/] },
	));

// Seen on Linux (run 51697074870): the page's read of the chat failed for a
// moment, the server (which holds no record of a computer's chat) was asked
// instead, and its empty answer turned the open chat into a new one. The Enter
// was refused there, then the chat came back with an empty box: the message
// was gone, with nothing said.
test("a read of the computer's chat that fails for a moment leaves the chat open, and the message typed meanwhile is sent", () =>
	withWeb("web-read-fails", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		await remoteStarts(false);
		const web = await open();
		await web.openThread(chatId);
		expect(await web.shows("Echo: Write the release notes")).toBe(true);
		await web.newChat();
		let failing = true;
		let failed = 0;
		await web.page.route("**/api/local-live/read", async (route) => {
			if (!failing) return route.continue();
			failed++;
			await route.fulfill({ status: 503, json: { error: "unavailable" } });
		});
		await web.openThread(chatId);
		await web.until(
			async () => failed,
			(count) => count > 0,
			20_000,
		);
		expect(failed, "a read of the chat failed").toBeGreaterThan(0);
		await delay(1000);
		app.model.sent.add("Add a changelog");
		await web.send("Add a changelog");
		failing = false;
		expect(await web.shows("Echo: Add a changelog")).toBe(true);
		expect(await web.page.locator("textarea").first().inputValue()).toBe("");
	}));

// The computer took the message, then the read right after it failed: the page
// said it was not sent and put it back in the box, and it ran a second time.
test("a message the computer took stays sent when the chat cannot be read after it, and runs once", () =>
	withWeb("web-accepted-unread", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		const web = await open();
		await web.openThread(chatId);
		expect(await web.shows("Echo: Write the release notes")).toBe(true);
		const box = web.page.locator("textarea").first();
		let failing = false;
		let failed = 0;
		await web.page.route("**/api/local-live/read", async (route) => {
			if (!failing) return route.continue();
			failed++;
			await route.fulfill({ status: 503, json: { error: "unavailable" } });
		});
		app.model.sent.add("Add a changelog");
		await box.click();
		await box.fill("Add a changelog");
		failing = true;
		await box.press("Enter");
		await web.until(
			async () => app.model.requestsFor("Add a changelog").length,
			(count) => count > 0,
			20_000,
		);
		// Past the 30 s after which an unanswered send is called not started.
		await delay(33_000);
		expect(failed, "the reads after the send failed").toBeGreaterThan(0);
		expect(await box.inputValue(), "not put back in the box").toBe("");
		expect(await web.userMessages()).toEqual([
			"Write the release notes",
			"Add a changelog",
		]);
		expect(await web.toasts()).toEqual([]);
		failing = false;
		expect(await web.shows("Echo: Add a changelog")).toBe(true);
		expect(await web.userMessages(), "shown once").toEqual([
			"Write the release notes",
			"Add a changelog",
		]);
		expect(app.model.requestsFor("Add a changelog")).toHaveLength(1);
	}));

test("from the web, a file attached to a message for a chat on the computer is never dropped silently", () =>
	withWeb(
		"web-attachment",
		async (app, open) => {
			const { chatId } = await projectWithChat(app, "Write the release notes");
			const web = await open();
			await web.openThread(chatId);
			await web.page
				.locator('input[type="file"]')
				.first()
				.setInputFiles({
					name: "notes.txt",
					mimeType: "text/plain",
					buffer: Buffer.from("release notes draft"),
				});
			await delay(800);
			app.model.sent.add("Read the attached notes");
			await web.send("Read the attached notes");
			const told = await web.shows(
				"Files and images can't be sent to a chat on your computer from the browser yet",
				15_000,
			);
			const reached = app.model
				.requestsFor("Read the attached notes")
				.some((request) => request.lastUser.includes("notes.txt"));
			// Either the file reaches the computer with its message, or the person is told.
			expect(
				told || reached,
				`told: ${told}; the computer's model saw the file: ${reached}; requests: ${app.model.requestsFor("Read the attached notes").length}`,
			).toBe(true);
			if (told)
				expect(app.model.requestsFor("Read the attached notes")).toEqual([]);
		},
		{ expected: [/Files and images can't be sent to a chat on your computer/] },
	));

test("the computer goes off while the web shows its chat, then comes back: the web says it is off, keeps the chat's model and place, then reads and sends again", () =>
	withWeb("web-computer-off", async (app, open) => {
		const { chatId } = await projectWithChat(app, "Write the release notes");
		const web = await open();
		await web.openThread(chatId);
		expect(await web.shows("Echo: Write the release notes")).toBe(true);
		const status = () =>
			web.page
				.locator(".sidebar-computer-status")
				.first()
				.innerText({ timeout: 1000 });
		const placeToggle = () =>
			web.page.evaluate(
				`[...document.querySelectorAll('[data-kind=chat-place] [role=radio]')].map(e => e.getAttribute('aria-checked')).join(',')`,
			) as Promise<string>;
		// The open chat is read again as when the person comes back to the tab
		// (the read that, while the computer was off, took the server's view of a
		// chat it has no record of: the model and place went blank). Forced here,
		// so the journey does not depend on whether such a read happens by chance.
		const readAgain = () =>
			web.page.evaluate(() => {
				const set = (state: string) => {
					Object.defineProperty(document, "visibilityState", {
						value: state,
						configurable: true,
					});
					window.dispatchEvent(new Event("visibilitychange"));
				};
				set("hidden");
				set("visible");
			});
		const model = await web.composerModel();
		const place = await placeToggle();
		expect(model, "the chat's model before").toMatch(/\w/);
		expect(model).not.toBe("Select model");
		expect(place, "the place toggle before (on the computer)").toBe(
			"true,false",
		);
		const holds = async (when: string) => {
			await readAgain();
			await delay(3000);
			expect(await web.composerModel(), `the chat's model ${when}`).toBe(model);
			expect(await placeToggle(), `the place toggle ${when}`).toBe(place);
		};
		await app.whileClosed(async () => {
			const off = await web.until(status, (text) => text === "offline", 90_000);
			expect(off.last, "the Computers line says it is off").toBe("offline");
			await holds("while the computer is off");
		});
		const back = await web.until(
			status,
			(text) => /chats?$/.test(text),
			90_000,
		);
		expect(back.last, "the computer is read again").toMatch(/chats?$/);
		await holds("once the computer is back");
		app.model.sent.add("Add a changelog");
		await web.send("Add a changelog");
		expect(await web.shows("Echo: Add a changelog")).toBe(true);
	}));

test("a computer with 300 chats in one project: the web lists them, stays responsive, and opens a 300-turn chat", () =>
	withWeb("web-many-chats", async (app, open) => {
		const project = await app.addProjectFromFolder();
		const folder = app.repos["shop-app"] as string;
		let ids: string[] = [];
		await app.whileClosed(() => {
			ids = seedChats({
				profile: app.profile,
				projectFolder: folder,
				count: 303,
				long: 3,
			});
		});
		const longest = ids.at(-1) as string;
		const web = await open();
		const responsive = await web.watchMainThread();
		const listedAt = Date.now();
		const row = await web.row(longest, 90_000);
		expect(row, "the newest chat of 303 is listed").not.toBeNull();
		const listMs = Date.now() - listedAt;
		// Every chat, not the first page of the computer's list: the oldest too,
		// and the Computers line counts them all (it said "50 chats" once).
		await web.openSidebar();
		// The oldest chats are folded into "Settled": a person opens it.
		await web.page
			.locator('.sidebar-settled-toggle[aria-expanded="false"]')
			.first()
			.click({ timeout: 10_000 })
			.catch(() => undefined);
		expect(
			await web.row(ids[0] as string, 30_000),
			"the oldest chat of 303 is listed",
		).not.toBeNull();
		const line = await web.until(
			() =>
				web.page
					.locator(".sidebar-computer-status")
					.first()
					.innerText({ timeout: 1000 }),
			(text) => text === "303 chats",
			30_000,
		);
		expect(line.last, "the Computers line counts every chat").toBe("303 chats");
		// The project's Super agent is listed (it was "Loading..." for good when
		// its row fell past the list's first page).
		const superAgent = await web.until(
			() => web.superAgentRows(),
			(rows) =>
				rows.some((entry) => entry.projectId === project.id && !entry.pending),
			30_000,
		);
		expect(
			superAgent.ok,
			`the Super agent row: ${JSON.stringify(superAgent.last)}`,
		).toBe(true);
		await web.reload();
		expect(
			await web.row(longest, 90_000),
			"listed again on a second load",
		).not.toBeNull();
		const openedAt = Date.now();
		await web.openThread(longest);
		expect(
			await web.shows("MANY 302/299", 90_000),
			"the long chat's last answer",
		).toBe(true);
		const openMs = Date.now() - openedAt;
		const blocked = await responsive();
		console.log(
			`[e2e] web-many-chats: listed in ${listMs} ms, opened in ${openMs} ms, longest main-thread block ${blocked.longestMs} ms, blocked ${blocked.totalMs} ms in all (project ${project.id})`,
		);
		// A person can still use the page: no single freeze of more than a few seconds.
		expect(blocked.longestMs).toBeLessThan(5_000);
		// With a chat open (its composer reads the computer's folders too), the
		// list stays whole for the next half minute: the composer's own read of
		// one page once replaced the sidebar's, so it flipped to "50 chats".
		const seen = new Set<string>();
		for (let i = 0; i < 30; i++) {
			seen.add(
				await web.page
					.locator(".sidebar-computer-status")
					.first()
					.innerText({ timeout: 1000 })
					.catch(() => ""),
			);
			await delay(1000);
		}
		expect([...seen], "the Computers line with a chat open").toEqual([
			"303 chats",
		]);
	}));
