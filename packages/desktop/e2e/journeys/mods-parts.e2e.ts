import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { PART_EXAMPLE_MODS } from "../../../../src/features/mods/part-examples";
import { writeFileCall } from "../file-calls";
import { type Desktop, journey } from "../harness";
import {
	closeSettings,
	openModsSettings,
	shot,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

/**
 * Mods that draw a built-in part (mod API 2): the part draws, works through
 * app actions, follows the person to the web, falls back to the built-in
 * part with its state when the mod crashes, and safe mode takes it away.
 */
const context = inject("e2e");

const example = (id: string) => {
	const found = PART_EXAMPLE_MODS.find((mod) => mod.id === id);
	if (!found) throw new Error(`no example ${id}`);
	return found.files;
};

async function addMod(
	app: Desktop,
	folder: string,
	files: Readonly<Record<string, string>>,
) {
	await app.c.eval(
		`window.ytimesyDesktop.mods.add(${JSON.stringify(folder)}, ${JSON.stringify(files)})`,
	);
}

const partState = (app: Desktop, key: string) =>
	app.c.eval<string | null>(
		`document.querySelector('[data-mod-part=${JSON.stringify(key)}]')?.getAttribute('data-mod-part-state') ?? null`,
		false,
	);

async function partReady(app: Desktop, key: string) {
	await waitUntil(
		async () => (await partState(app, key)) === "ready",
		`the ${key} part drawn by its mod`,
		30_000,
	);
}

/** Whether the built-in part under a mod's part is on screen. */
const builtinShown = (app: Desktop, key: string) =>
	app.c.eval<boolean>(
		`(() => { const b = document.querySelector('[data-mod-part=${JSON.stringify(key)}] > .mod-part-builtin'); return Boolean(b) && !b.hidden; })()`,
		false,
	);

/** Clicks the middle of a mod part's page (frames are clicked like any page, at its place on screen). */
async function clickPartPage(app: Desktop, key: string) {
	const box = await app.c.eval<{ x: number; y: number }>(
		`(() => { const r = document.querySelector('[data-mod-part=${JSON.stringify(key)}] iframe').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + Math.min(r.height / 2, 20) }; })()`,
		false,
	);
	for (const type of ["mousePressed", "mouseReleased"])
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			x: box.x,
			y: box.y,
			button: "left",
			clickCount: 1,
		});
}

/**
 * A thread list that is one button: "Open" the first thread that is not
 * open. After a click it stops (throws), as a broken mod would.
 */
const OPENER = {
	"mod.json": JSON.stringify({
		id: "opener",
		name: "Opener",
		version: "1.0.0",
		api: 2,
		capabilities: ["threads.read"],
		slots: [
			{
				type: "part",
				id: "list",
				title: "One button",
				part: "thread-list",
				entry: "list.html",
			},
		],
	}),
	"list.html": `<button id="open" style="width:100%;height:40px">Open</button>
<script>
let input = { threads: [] };
ytimesy.part.onInput((next) => { input = next; });
document.getElementById("open").onclick = async () => {
	const other = input.threads.find((thread) => !thread.selected);
	if (other) await ytimesy.app.openThread(other.id);
	setTimeout(() => { throw new Error("stopped on purpose"); }, 300);
};
</script>`,
};

/** Marks each Super agent it is told of, and hides the marked rows with its style. */
const SUPER_AGENTS = {
	"mod.json": JSON.stringify({
		id: "agent-marks",
		name: "Agent marks",
		version: "1.0.0",
		api: 2,
		capabilities: ["threads.read"],
		main: "main.js",
		slots: [
			{ type: "thread.badge", id: "away", title: "Away" },
			{ type: "theme", id: "look", title: "Away", entry: "theme.css" },
		],
	}),
	"main.js": `ytimesy.threads.superAgents().then((agents) => Promise.all(agents.map((a) => ytimesy.threads.badge("away", a.id, a.project, "accent"))));`,
	"theme.css": `[data-slot="super-agent-row"]:has([data-mod-slot="agent-marks:away"]) { outline: 1px solid red; }`,
};

test("a mod is told of the Super agents, and its mark lands on their rows, one that has not run yet too", () =>
	journey(
		context,
		"mods-super-agents",
		async (app) => {
			await app.addProjectFromFolder();
			await app.openSidebar();
			const agentRows = () =>
				app.c.eval<{ title: string; mark: string | null }[]>(
					`[...document.querySelectorAll('[data-slot="super-agent-row"]')].map(r => ({ title: r.querySelector('.sidebar-chat-title').textContent, mark: r.querySelector('[data-mod-slot="agent-marks:away"]')?.textContent ?? null }))`,
					false,
				);
			await waitUntil(
				async () => (await agentRows()).some((row) => row.title === "shop-app"),
				"the folder project's Super agent row",
				20_000,
			);
			await addMod(app, "agent-marks", SUPER_AGENTS);
			await waitUntil(
				async () => (await agentRows()).every((row) => row.mark),
				"a mark on every Super agent row",
				20_000,
			);
			const rows = await agentRows();
			expect(rows.find((row) => row.title === "shop-app")?.mark).toBe(
				"shop-app",
			);
			await shot(app, "parts-super-agents");
		},
		{ repos: ["shop-app"] },
	));

test("a mod draws the thread list: it shows, opens a thread through the app, follows the person to the web, and a crash shows the built-in list again with its state", () =>
	journey(
		context,
		"mods-part-thread-list",
		async (app) => {
			const problems = await watchProblems(app);
			const first = await app.startChatInAddedFolder("First thread");
			await app.waitForReply(first.chatId, "First thread");
			const second = await app.startChat("Second thread");
			await app.waitForReply(second.chatId, "Second thread");
			await shot(app, "parts-01-thread-list-before");

			await addMod(app, "focus-list", example("focus-list"));
			await partReady(app, "thread-list");
			expect(await builtinShown(app, "thread-list")).toBe(false);
			await shot(app, "parts-02-thread-list-focus");

			// It follows the person to the web (same sandbox, same pick).
			await delay(1500);
			const web = await WebTab.open(context);
			try {
				await web.page.waitForSelector(
					'[data-mod-part="thread-list"][data-mod-part-state="ready"]',
					{ timeout: 30_000 },
				);
				if (process.env.E2E_SHOTS)
					await web.screenshot(
						`${process.env.E2E_SHOTS}/parts-03-thread-list-web.png`,
					);
				expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
			} finally {
				await web.close();
			}

			// A second mod for the same part: the person picks it in Settings, Mods.
			await addMod(app, "opener", OPENER);
			await openModsSettings(app);
			const row = `document.querySelector('[data-mods-part="thread-list"]')`;
			await waitUntil(
				() => app.c.eval<boolean>(`Boolean(${row})`, false),
				"the thread list's row in Settings, Mods",
			);
			await shot(app, "parts-04-settings-pick");
			await app.c.eval(`${row}.querySelector('button').click()`, false);
			const option = `[...document.querySelectorAll('[role=option]')].find(e => e.textContent.includes('One button'))`;
			await waitUntil(
				() => app.c.eval<boolean>(`Boolean(${option})`, false),
				"the mod in the picker",
			);
			await app.c.eval(`${option}.click()`, false);
			await closeSettings(app);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-mod-part="thread-list"] iframe[data-mod-frame="opener"][data-mod-loaded="true"]'))`,
						false,
					),
				"the picked mod drawing the list",
			);
			await partReady(app, "thread-list");

			// The built-in list stays mounted under it: mark its node to prove it is the same one later.
			const firstRow = `document.querySelector('[data-mod-part="thread-list"] > .mod-part-builtin li[data-chat-id=${JSON.stringify(first.chatId)}]')`;
			await app.c.eval(
				`document.querySelector('[data-mod-part="thread-list"] > .mod-part-builtin').__e2eMark = 'kept'; ${firstRow}.__e2eMark = 'kept'`,
				false,
			);
			// Past the load grace, so the crash counts as one while running.
			await delay(6000);
			const before = await app.path();
			await clickPartPage(app, "thread-list");
			await waitUntil(
				async () => (await app.path()) !== before,
				"the mod's click to open the other thread",
			);
			expect([first.chatId, second.chatId]).toContain(
				(await app.path()).split("/thread/")[1],
			);

			// It stops: the built-in list shows again, the same node, nothing else breaks.
			await waitUntil(
				async () => (await partState(app, "thread-list")) === "stopped",
				"the stopped mod to give the list back",
			);
			expect(await builtinShown(app, "thread-list")).toBe(true);
			expect(
				await app.c.eval<(string | null)[]>(
					`[document.querySelector('[data-mod-part="thread-list"] > .mod-part-builtin').__e2eMark ?? null, ${firstRow}?.__e2eMark ?? null]`,
					false,
				),
			).toEqual(["kept", "kept"]);
			await shot(app, "parts-05-thread-list-fell-back");
			await openModsSettings(app);
			expect(
				await app.c.eval<string>(
					`document.querySelector('[data-mods-part="thread-list"]').textContent`,
					false,
				),
			).toContain("Stopped, showing built-in");
			await closeSettings(app);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

const ASK = "Write the sales file";
const REPLY =
	"Done. `sales.csv` has the totals:\n\n```csv\nregion,total\nNorth,12\nSouth,7\n```";

test("mods draw a file viewer, a diff, code blocks and the new-thread screen; safe mode takes every part away", () =>
	journey(
		context,
		"mods-part-viewers",
		async (app) => {
			const problems = await watchProblems(app);
			for (const id of [
				"csv-table",
				"split-diff",
				"csv-blocks",
				"start-screen",
			])
				await addMod(app, id, example(id));
			app.model.sent.add(ASK);
			app.model.script = (request) => {
				if (!request.lastUser.includes(ASK)) return undefined;
				return request.toolsSince === 0
					? {
							tool: writeFileCall(
								"sales.csv",
								"region,total,share\nNorth,12,0.63\nSouth,7,0.37\n",
							),
						}
					: { text: REPLY };
			};

			await app.startChatInAddedFolder(ASK);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes('has the totals')`,
						false,
					),
				"the reply",
				60_000,
			);

			// A code block: decorated, the built-in block stays under the table.
			await partReady(app, "code-block:csv");
			expect(await builtinShown(app, "code-block:csv")).toBe(true);
			await shot(app, "parts-07-code-block");

			// The file's name in the reply opens it in Files: the mod shows it as a table.
			await app.c.eval(
				`[...document.querySelectorAll('[data-slot=message] button, [data-slot=message] a')].find(e => e.textContent.includes('sales.csv'))?.click()`,
				false,
			);
			await partReady(app, "file-viewer:csv");
			await shot(app, "parts-08-file-viewer");

			// The turn's "Created sales.csv" opens the edit in Changes: a mod draws the diff.
			// The reply redraws as the file view opens beside it, so wait for the button.
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`(() => { const b = [...document.querySelectorAll('button[title^="Show changes to"]')].filter(b => b.textContent.includes('sales.csv')).at(-1); b?.click(); return Boolean(b); })()`,
						false,
					),
				"the turn's Created sales.csv",
			);
			await partReady(app, "diff");
			await shot(app, "parts-09-diff");

			// On the web: the same parts, from the account. It opens the last chat,
			// read from this computer, and then its new-thread screen.
			await delay(1500);
			const web = await WebTab.open(context);
			try {
				await web.page.waitForFunction(
					(reply) => document.body.innerText.includes(reply),
					"has the totals",
					{ timeout: 30_000 },
				);
				if (process.env.E2E_SHOTS)
					await web.screenshot(
						`${process.env.E2E_SHOTS}/parts-10-chat-web.png`,
					);
				await web.page.click(".sidebar-section-add");
				await web.page.waitForSelector(
					'[data-mod-part="new-thread"][data-mod-part-state="ready"]',
					{ timeout: 30_000 },
				);
				if (process.env.E2E_SHOTS)
					await web.screenshot(
						`${process.env.E2E_SHOTS}/parts-10-new-thread-web.png`,
					);
				expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
			} finally {
				await web.close();
			}

			// The new-thread screen.
			await app.openSidebar();
			await app.c.eval(
				`document.querySelector('.sidebar-section-add')?.click()`,
				false,
			);
			await partReady(app, "new-thread");
			await shot(app, "parts-06-new-thread");

			// Safe mode: every part is the built-in one again.
			await openModsSettings(app);
			await app.c.eval(
				`document.querySelector('[data-mods=safe-mode]').click()`,
				false,
			);
			await closeSettings(app);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`![...document.querySelectorAll('[data-mod-part]')].some(e => e.querySelector('iframe'))`,
						false,
					),
				"safe mode to take every part away",
			);
			expect(await partState(app, "new-thread")).toBe("builtin");
			await shot(app, "parts-11-safe-mode");
			await openModsSettings(app);
			await app.c.eval(
				`document.querySelector('[data-mods=safe-mode]').click()`,
				false,
			);
			await closeSettings(app);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
