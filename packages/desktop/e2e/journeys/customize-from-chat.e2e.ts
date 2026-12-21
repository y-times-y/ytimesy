import { execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	computed,
	modLoaded,
	toastsSoFar,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

// Any chat in the desktop app changes ytimesy itself with app_customize:
// live, one version per turn, Undo in the chat, and a broken mod goes back
// to its last working version by itself. The person's project stays code.

const SIDEBAR = '[data-slot="sidebar"]';
// Nearly black, so the sidebar's muted text passes the app's self-check (4.5:1)
// on a highlighted row too, which is lighter than the sidebar.
const BLUE = "rgb(4, 8, 24)";
/** The built-in sidebar: solid on the web, translucent in the Mac app. */
const BUILT_IN = /^rgba?\(10, 10, 10(, 0.55)?\)$/;
const STYLE = `[data-slot="sidebar"] { --app-sidebar-bg: ${BLUE}; }\n`;
const CARD = `document.querySelector('[data-kind=app-change]')`;

type Call = { name: string; input: Record<string, unknown> };

/** The scripted agent makes these calls in order for a message holding `ask`, then answers. */
function agentCalls(app: Desktop, ask: string, calls: Call[], done: string) {
	const before = app.model.script;
	app.model.script = (request) => {
		if (!request.lastUser.includes(ask)) return before?.(request);
		const next = calls[request.toolsSince];
		return next ? { tool: next } : { text: done };
	};
}

/** Every file any branch or worktree of the project holds (the chat works on its own). */
function projectFiles(repo: string) {
	const worktrees = execFileSync("git", ["worktree", "list", "--porcelain"], {
		cwd: repo,
		encoding: "utf8",
	})
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => line.slice("worktree ".length));
	const committed = execFileSync(
		"git",
		["log", "--all", "--format=", "--name-only"],
		{ cwd: repo, encoding: "utf8" },
	);
	return [
		committed,
		...worktrees.map((dir) =>
			existsSync(dir) ? readdirSync(dir).join("\n") : "",
		),
	].join("\n");
}

const styles = (app: Desktop) =>
	app.c.eval<string[]>(
		"window.ytimesyDesktop.mods.read().then(s => s.styles.map(x => x.path))",
	);

test("a normal chat asked to change the app writes a style: the app changes live, the chat shows the change with Undo, and Undo takes it away", () =>
	journey(
		context,
		"customize-from-chat",
		async (app) => {
			const problems = await watchProblems(app);
			const ask = "Make ytimesy's sidebar dark blue";
			const done = "The sidebar is dark blue now.";
			agentCalls(
				app,
				ask,
				[
					{ name: "app_customize", input: { action: "guide" } },
					{
						name: "app_customize",
						input: {
							action: "write",
							path: "styles/sidebar.css",
							content: STYLE,
						},
					},
				],
				done,
			);
			expect(await computed(app, SIDEBAR, "background-color")).toMatch(
				BUILT_IN,
			);
			await app.addProjectFromFolder();
			const chat = await app.startChat(ask, { folder: "shop-app" });
			await waitUntil(
				async () => app.model.requestsFor(ask).some((r) => r.tools.length > 0),
				"the turn's first model request",
				60_000,
			);
			expect(
				app.model.requestsFor(ask).find((r) => r.tools.length > 0)?.tools,
				"every chat is offered app_customize",
			).toContain("app_customize");
			// Live, with no reload.
			await waitUntil(
				async () => (await computed(app, SIDEBAR, "background-color")) === BLUE,
				"the new style to show",
				60_000,
			);
			await app.waitForState(chat.chatId, "idle");
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(${CARD}?.innerText.includes('Changed the app: styles/sidebar.css'))`,
						false,
					),
				"the chat's card for the change",
			);
			// The guide came back to the agent, and the turn is one version.
			expect(
				app.model
					.requestsFor(ask)
					.some((request) =>
						String(request.lastToolResult ?? "").includes("Customize ytimesy"),
					),
				"the guide reached the agent",
			).toBe(true);
			await waitUntil(
				async () =>
					(
						await app.c.eval<{ label: string }[]>(
							"window.ytimesyDesktop.mods.history()",
						)
					).some((entry) => entry.label === `After: ${ask}`),
				"the turn's version",
			);
			// The project was not touched.
			expect(
				projectFiles(app.repos["shop-app"] as string),
				"nothing written in the project",
			).not.toContain("sidebar.css");

			await app.c.eval(
				`document.querySelector('[data-kind=app-change] [data-app-change=undo]').click()`,
				false,
			);
			await waitUntil(
				async () =>
					BUILT_IN.test(
						(await computed(app, SIDEBAR, "background-color")) ?? "",
					),
				"Undo to take the style away",
			);
			expect(await styles(app)).toEqual([]);
			// The style goes first; the card says "undone" once the restore calls
			// have all returned, a moment later.
			await waitUntil(
				async () =>
					(await app.c.eval<string>(
						`${CARD}?.getAttribute('data-answer') ?? ''`,
						false,
					)) === "undone",
				"the card to say the change is undone",
			);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

test("the person's own project UI is edited in the project, not the app; an unclear request gets one question and no change", () =>
	journey(
		context,
		"customize-project-vs-app",
		async (app) => {
			const problems = await watchProblems(app);
			const project = "Add a sidebar to my app";
			agentCalls(
				app,
				project,
				[
					{
						name: "write",
						input: {
							path: "sidebar.html",
							content: "<nav>Home Settings</nav>\n",
						},
					},
				],
				"Added a sidebar to your app.",
			);
			const unclear = "Make the sidebar darker";
			const question = "Your project, or ytimesy itself?";
			agentCalls(app, unclear, [], question);
			await app.addProjectFromFolder();
			const chat = await app.startChat(project, { folder: "shop-app" });
			await app.waitForState(chat.chatId, "idle");
			// The chat works on its own branch of the project: the file is there.
			const repo = app.repos["shop-app"] as string;
			await waitUntil(
				async () => projectFiles(repo).includes("sidebar.html"),
				"the project's file on the chat's branch",
			);
			app.model.sent.add(unclear);
			await app.send(unclear);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes(${JSON.stringify(question)})`,
						false,
					),
				"the one question",
				60_000,
			);
			await app.waitForState(chat.chatId, "idle");
			await delay(800);
			// Neither changed the app.
			expect(await styles(app)).toEqual([]);
			expect(await app.c.eval<boolean>(`Boolean(${CARD})`, false)).toBe(false);
			expect(await computed(app, SIDEBAR, "background-color")).toMatch(
				BUILT_IN,
			);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

const COST_TAB = "cost-panel:cost";
const COST_MANIFEST = JSON.stringify({
	id: "cost-panel",
	name: "Cost panel",
	version: "1.0.0",
	api: 1,
	description: "What this chat cost.",
	slots: [
		{ type: "panel.tab", id: "cost", title: "Cost", entry: "panel.html" },
	],
});

const modTab = (app: Desktop, key: string) =>
	app.c.eval<boolean>(
		`Boolean(document.querySelector('[data-mod-tab=${JSON.stringify(key)}]'))`,
		false,
	);

async function openModTab(app: Desktop, key: string) {
	await app.c.eval(
		`(() => { const b = document.querySelector('[data-mod-tab=${JSON.stringify(key)}] button'); if (document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true') document.querySelector('.workspace-inspector-toggle')?.click(); b?.click(); })()`,
		false,
	);
	await waitUntil(
		() => modLoaded(app, key),
		`the mod tab ${key} to load`,
		20_000,
	);
}

test("a chat adds a panel to the app, then a change breaks it: the mod goes back to its last working version by itself and the chat keeps working", () =>
	journey(
		context,
		"customize-from-chat-revert",
		async (app) => {
			const problems = await watchProblems(app);
			const add = "Add a cost panel to ytimesy";
			agentCalls(
				app,
				add,
				[
					{
						name: "app_customize",
						input: {
							action: "write",
							path: "cost-panel/mod.json",
							content: COST_MANIFEST,
						},
					},
					{
						name: "app_customize",
						input: {
							action: "write",
							path: "cost-panel/panel.html",
							content: "<p>Cost: $0.12</p>",
						},
					},
				],
				"Added a Cost tab to the right panel.",
			);
			const breakIt = "Make ytimesy's cost panel fancier";
			agentCalls(
				app,
				breakIt,
				[
					{
						name: "app_customize",
						input: {
							action: "write",
							path: "cost-panel/panel.html",
							content: `<script>throw new Error("broken on purpose")</script>`,
						},
					},
				],
				"Made the cost panel fancier.",
			);
			await app.addProjectFromFolder();
			const chat = await app.startChat(add, { folder: "shop-app" });
			await waitUntil(() => modTab(app, COST_TAB), "the panel, live", 60_000);
			await app.waitForState(chat.chatId, "idle");
			await openModTab(app, COST_TAB);

			app.model.sent.add(breakIt);
			await app.send(breakIt);
			await waitUntil(
				async () =>
					(await toastsSoFar(app)).some((text) =>
						text.includes("Cost panel went back to its last working version"),
					),
				"the calm notice that it went back",
				60_000,
			);
			const page = await app.c.eval<string>(
				`window.ytimesyDesktop.mods.read().then(s => s.mods.find(m => m.folder === 'cost-panel').files['panel.html'])`,
			);
			expect(page).not.toContain("broken on purpose");
			await app.waitForState(chat.chatId, "idle");
			app.model.script = undefined;
			app.model.sent.add("Still working?");
			await app.send("Still working?");
			await app.waitForReply(chat.chatId, "Still working?");
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
