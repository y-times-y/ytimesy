import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

/**
 * Settings, Mods' example pictures (public/mods/examples/<id>-before.png and
 * -after.png): the real app with synthetic data, before and after each
 * example is added, cropped to the part it changes. Run on demand:
 *   E2E_EXAMPLE_PICTURES=<folder> pnpm e2e:desktop mods-example-pictures
 * then copy the folder's pictures into public/mods/examples.
 */
const context = inject("e2e");
const OUT = process.env.E2E_EXAMPLE_PICTURES ?? "";

const BLOCKS_REPLY_SELECTOR = '[data-e2e-picture="blocks"]';
const markBlocksReply = (app: Desktop) =>
	app.c.eval(
		`[...document.querySelectorAll('[data-role=assistant]')].find(e => e.innerText.includes('Mostly green'))?.setAttribute('data-e2e-picture', 'blocks')`,
		false,
	);

const REGION: Record<string, string> = {
	"pr-checklist": "#workspace-inspector",
	"token-usage": "#workspace-inspector",
	"turn-cost": '[data-slot="composer"]',
	"summarize-chat": '[data-slot="message"][data-role="assistant"]',
	standup: '[data-slot="composer"]',
	"compact-sidebar": '[data-slot="sidebar"]',
	"ask-for-tests": '[data-slot="composer"]',
	"github-status": '[data-slot="sidebar"]',
	charts: BLOCKS_REPLY_SELECTOR,
	checklist: BLOCKS_REPLY_SELECTOR,
	notebook: ".workspace-shell",
	"review-shortcuts": ".command-palette",
	"stale-threads": '[data-slot="sidebar"]',
	"thread-reference": '!wide [data-slot="sidebar"]',
	"quote-selection": BLOCKS_REPLY_SELECTOR,
	"focus-timer": "!right .workspace-main",
	"prompt-templates": "!right .workspace-main",
	"calm-light": "body",
};

/** The reply the reply-block examples draw (sent before the pictures). */
const BLOCKS_ASK = "How did the builds go this week";
const BLOCKS_REPLY = [
	"Mostly green; Wednesday's failures were the flaky login test.",
	"",
	"```chart",
	JSON.stringify({
		type: "bar",
		title: "Builds this week",
		unit: "builds",
		labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
		series: [
			{ name: "Passed", values: [18, 22, 19, 25, 21] },
			{ name: "Failed", values: [2, 1, 4, 1, 0] },
		],
	}),
	"```",
	"",
	':::checklist{title="Release 2.4"}',
	"- Tag v2.4.0",
	"- Write the release notes",
	"- Announce it in the changelog",
	":::",
].join("\n");

/** What has to be open for the before picture too (the palette). */
async function prepare(app: Desktop, id: string) {
	if (id === "review-shortcuts") {
		await app.c.eval(`document.activeElement?.blur()`, false);
		for (const type of ["rawKeyDown", "keyUp"])
			await app.c.send("Input.dispatchKeyEvent", {
				type,
				key: "k",
				code: "KeyK",
				windowsVirtualKeyCode: 75,
				modifiers: process.platform === "darwin" ? 4 : 2,
			});
		await delay(500);
		await app.c.send("Input.insertText", { text: "ask" });
		await delay(300);
	}
}

/** Closes what `prepare` or `show` opened. */
async function tidy(app: Desktop) {
	for (const type of ["rawKeyDown", "keyUp"])
		await app.c.send("Input.dispatchKeyEvent", {
			type,
			key: "Escape",
			code: "Escape",
			windowsVirtualKeyCode: 27,
		});
	await app.c.eval(`getSelection()?.removeAllRanges()`, false);
	await delay(400);
}

async function picture(app: Desktop, region: string, file: string) {
	// "!bottom <selector>": the lowest 640 px of it (where the message box is).
	// "!right <selector>": its right half, lowest 640 px (a corner overlay).
	// "!wide <selector>": it and 320 px to its right (a menu that opens beside it).
	const [, mode, rest] = /^!(bottom|right|wide) (.*)$/.exec(region) ?? [];
	const bottom = mode === "bottom" || mode === "right";
	const selector = rest ?? region;
	// The reply with blocks, marked again each time (a re-render drops the mark).
	await waitUntil(
		async () => {
			if (selector === BLOCKS_REPLY_SELECTOR) await markBlocksReply(app);
			return app.c.eval<boolean>(
				`Boolean(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width)`,
				false,
			);
		},
		`${selector} on screen`,
		15_000,
	);
	const box = await app.c.eval<{
		x: number;
		y: number;
		width: number;
		height: number;
	}>(
		`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); const h = Math.min(r.height, 640); const half = ${mode === "right"} ? r.width / 2 : 0; return { x: r.x + half, y: ${bottom ? "r.bottom - h" : "r.y"}, width: r.width - half + (${mode === "wide"} ? 320 : 0), height: h }; })()`,
		false,
	);
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{
			format: "png",
			clip: { ...box, scale: 1 },
		},
	);
	writeFileSync(file, Buffer.from(data, "base64"));
	// sips is macOS only; elsewhere the picture keeps its full size.
	if (process.platform === "darwin")
		execFileSync("sips", ["--resampleWidth", "480", file], { stdio: "ignore" });
}

/** The right panel open, for the examples that add a tab there. */
async function openPanel(app: Desktop) {
	await app.c.eval(
		`document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true' && document.querySelector('.workspace-inspector-toggle')?.click()`,
		false,
	);
	await delay(600);
}

/** What makes each example show: its tab open, a turn finished, a command run. */
async function show(app: Desktop, id: string) {
	const tab = {
		"pr-checklist": "pr-checklist:list",
		"token-usage": "token-usage:usage",
	}[id];
	if (tab) {
		await openPanel(app);
		await app.c.eval(
			`document.querySelector('[data-mod-tab="${tab}"] button')?.click()`,
			false,
		);
	}
	if (id === "standup") {
		await app.c.eval(`document.querySelector('textarea').focus()`, false);
		await app.c.send("Input.insertText", { text: "/standup" });
		await delay(300);
		await app.c.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
		await app.c.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
	}
	if (id === "turn-cost") {
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('iframe[data-mod-frame="turn-cost"][data-mod-loaded=true]'))`,
					false,
				),
			"the cost mod to load",
		);
		await app.send("How big is the bundle?");
		await app.waitForReply(
			(await app.path()).split("/thread/")[1] ?? "",
			"How big is the bundle?",
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mod-slot="turn-cost:cost"]'))`,
					false,
				),
			"the cost status",
		);
	}
	if (id === "summarize-chat") {
		const at = await app.c.eval<{ x: number; y: number }>(
			`(() => { const r = document.querySelector('[data-slot="message"][data-role="assistant"]').getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; })()`,
			false,
		);
		await app.c.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: at.x,
			y: at.y,
		});
	}
	if (id === "notebook") {
		// A note as a person leaves it (the mod keeps its notes in its own storage).
		const notes = [
			{
				id: "n1",
				title: "Release 2.4",
				body: "Ship on Thursday, after the login fix lands.\n\n[ ] Tag the version\n[ ] Write the release notes\n[x] Freeze main\n\nRisks: the session cookie change needs a note for self-hosters.",
				at: Date.now() - 4 * 60_000,
			},
			{
				id: "n2",
				title: "Auth cleanup",
				body: "Drop the legacy token path once every client is on 2.3.",
				at: Date.now() - 3 * 3_600_000,
			},
		];
		await app.c.eval(
			`localStorage.setItem('ytimesy.mod-storage.notebook', ${JSON.stringify(JSON.stringify({ notes: JSON.stringify(notes) }))})`,
			false,
		);
		await app.openSidebar();
		await app.c.eval(
			`document.querySelector('[data-mod-page-entry="notebook:notebook"]')?.click()`,
			false,
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('iframe[data-mod-slot="notebook:notebook"][data-mod-loaded=true]'))`,
					false,
				),
			"the notebook page",
		);
	}
	if (id === "thread-reference") {
		await app.openSidebar();
		// The pointer away from the rows: no hover card over the menu.
		await app.c.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: 900,
			y: 600,
		});
		await delay(600);
		await app.c.eval(
			`document.querySelector('li.sidebar-chat-row [data-mod-thread-menu]')?.click()`,
			false,
		);
	}
	if (id === "quote-selection") {
		await app.c.eval(
			`(() => { const m = [...document.querySelectorAll('[data-role=assistant]')].at(-1); const p = m.querySelector('p') ?? m; const r = document.createRange(); r.selectNodeContents(p); const s = getSelection(); s.removeAllRanges(); s.addRange(r); document.dispatchEvent(new Event('selectionchange')); })()`,
			false,
		);
	}
	if (id === "prompt-templates") {
		await app.c.eval(
			`document.querySelector('[data-mod-composer-menu]')?.click()`,
			false,
		);
	}
	if (id === "github-status") {
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mod-question=host]'))`,
					false,
				),
			"the one-time question",
		);
		await app.c.eval(
			`[...document.querySelectorAll('[data-mod-question=host] button')].find(b => b.textContent === 'Allow')?.click()`,
			false,
		);
		await delay(4000);
	}
	await delay(2000);
}

test.skipIf(!OUT)(
	"pictures of each example mod, before and after",
	() =>
		journey(
			context,
			"mods-example-pictures",
			async (app) => {
				mkdirSync(OUT, { recursive: true });
				app.model.script = (request) =>
					request.lastUser.includes(BLOCKS_ASK) && !request.toolsSince
						? { text: BLOCKS_REPLY }
						: undefined;
				const chat = await app.startChatInAddedFolder(
					"Add a login form to the settings page",
				);
				await app.waitForReply(
					chat.chatId,
					"Add a login form to the settings page",
				);
				const only = process.env.E2E_EXAMPLE_ONLY?.split(",");
				for (const example of EXAMPLE_MODS) {
					if (only && !only.includes(example.id)) continue;
					const region = REGION[example.id] ?? "body";
					if (region === "#workspace-inspector") await openPanel(app);
					if (example.id === "charts") {
						app.model.sent.add(BLOCKS_ASK);
						await app.send(BLOCKS_ASK);
						await waitUntil(
							() =>
								app.c.eval<boolean>(
									`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes('Mostly green'))`,
									false,
								),
							"the reply with blocks",
							60_000,
						);
						// Two threads nobody touched for days (Stale threads marks them).
						const db = new pg.Client({ connectionString: context.databaseUrl });
						await db.connect();
						try {
							await db.query(
								`update agent_session set updated_at = now() - make_interval(days => case title when 'Thread 1' then 3 else 9 end) where title in ('Thread 1', 'Thread 2')`,
							);
						} finally {
							await db.end();
						}
						await app.reload();
						await waitUntil(
							() =>
								app.c.eval<boolean>(
									`[...document.querySelectorAll('[data-role=assistant]')].some(e => e.innerText.includes('Mostly green'))`,
									false,
								),
							"the reply with blocks after a reload",
							60_000,
						);
						await delay(1500);
						// The pictures of reply examples are of this reply.
						await app.c.eval(
							`[...document.querySelectorAll('[data-role=assistant]')].find(e => e.innerText.includes('Mostly green'))?.setAttribute('data-e2e-picture', 'blocks')`,
							false,
						);
						await delay(1500);
					}
					await prepare(app, example.id);
					await picture(app, region, join(OUT, `${example.id}-before.png`));
					await app.c.eval(
						`window.ytimesyDesktop.mods.add(${JSON.stringify(example.id)}, ${JSON.stringify(example.files)})`,
					);
					await waitUntil(
						() =>
							app.c.eval<boolean>(
								`window.ytimesyDesktop.mods.read().then(s => s.mods.some(m => m.folder === ${JSON.stringify(example.id)}))`,
							),
						`${example.id} added`,
					);
					await delay(1000);
					await show(app, example.id);
					await picture(app, region, join(OUT, `${example.id}-after.png`));
					await tidy(app);
					await app.c.eval(
						`window.ytimesyDesktop.mods.remove(${JSON.stringify(example.id)})`,
					);
					await delay(800);
				}
			},
			{ repos: ["shop-app"] },
		),
	// Every example, each added, shown, pictured and removed.
	1_200_000,
);
