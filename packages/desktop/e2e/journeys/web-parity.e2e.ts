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

/** Runs a journey with the app and a browser tab of the same person; both are kept as evidence on a failure. */
function withWeb(
	name: string,
	body: (app: Desktop, web: () => Promise<WebPage>) => Promise<void>,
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
	}));
