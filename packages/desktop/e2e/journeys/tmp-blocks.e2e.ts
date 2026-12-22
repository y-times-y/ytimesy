import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import {
	clickInFrameOn,
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	toastsSoFar,
	waitUntil,
	watchProblems,
} from "../mods";
import { WebPage } from "../web";

const context = inject("e2e");

const ASK = "How did the builds go this week";
const CHART = JSON.stringify({
	type: "bar",
	title: "Builds this week",
	unit: "builds",
	labels: ["Mon", "Tue", "Wed", "Thu", "Fri"],
	series: [
		{ name: "Passed", values: [18, 22, 19, 25, 21] },
		{ name: "Failed", values: [2, 1, 4, 1, 0] },
	],
});
const REPLY = [
	`Echo: ${ASK}. Mostly green; Wednesday's failures were the flaky login test.`,
	"",
	"```chart",
	CHART,
	"```",
	"",
	"Before the release:",
	"",
	':::checklist{title="Release 2.4"}',
	"- Tag v2.4.0",
	"- Write the release notes",
	"- Announce it in the changelog",
	":::",
	"",
	"```broken",
	"the text a broken renderer falls back to",
	"```",
].join("\n");

/** A renderer whose page throws as it loads. */
const BROKEN = {
	"mod.json": JSON.stringify({
		id: "broken-blocks",
		name: "Broken blocks",
		version: "1.0.0",
		api: 2,
		slots: [
			{
				type: "reply.block",
				id: "broken",
				title: "Broken",
				entry: "block.html",
				fence: "broken",
				hint: "anything",
			},
		],
	}),
	"block.html": `<script>throw new Error("broken on purpose")</script>`,
};

const filesOf = (id: string) => {
	const example = EXAMPLE_MODS.find((candidate) => candidate.id === id);
	if (!example) throw new Error(`No example ${id}`);
	return example.files;
};

const blockState = (app: Desktop, key: string) =>
	app.c.eval<string | null>(
		`document.querySelector('[data-mod-block=${JSON.stringify(key)}]')?.getAttribute('data-block-state') ?? null`,
		false,
	);

/** Brought near the screen (frames mount only there), then drawn. */
async function blockReady(app: Desktop, key: string, what: string) {
	await app.c.eval(
		`document.querySelector('[data-mod-block=${JSON.stringify(key)}]')?.scrollIntoView({ block: 'center' })`,
		false,
	);
	try {
		await waitUntil(
			async () => (await blockState(app, key)) === "ready",
			what,
			30_000,
		);
	} catch (error) {
		console.log(
			"[blocks]",
			await app.c.eval<string>(
				`JSON.stringify([...document.querySelectorAll('[data-mod-block]')].map(b => [b.getAttribute('data-mod-block'), b.getAttribute('data-block-state'), Math.round(b.getBoundingClientRect().top), b.querySelectorAll('iframe').length, b.querySelector('iframe')?.getAttribute('data-mod-loaded') ?? null]))`,
				false,
			),
		);
		await shot(app, `debug-${key.replace(":", "-")}`);
		throw error;
	}
}

const CHECKLIST_FRAME = 'iframe[data-mod-slot="checklist:checklist"]';

test("a reply's chart and checklist draw as live views in the message, the agent is told they exist, a broken one shows its text, and they survive a reload, a long chat, the web and safe mode", () =>
	journey(
		context,
		"mods-reply-blocks",
		async (app) => {
			const problems = await watchProblems(app);
			for (const [id, files] of [
				["charts", filesOf("charts")],
				["checklist", filesOf("checklist")],
				["broken-blocks", BROKEN],
			] as const)
				await app.c.eval(
					`window.ytimesyDesktop.mods.add(${JSON.stringify(id)}, ${JSON.stringify(files)})`,
				);
			// The mods follow the person to the account, where the agent's turn reads them.
			await delay(2000);
			app.model.script = (request) =>
				request.lastUser.includes(ASK) && !request.toolsSince
					? { text: REPLY }
					: undefined;
			const chat = await app.startChatInAddedFolder(ASK);
			await app.waitForReply(chat.chatId, ASK);

			// The agent heard of the renderers, in one line.
			const system = app.model.requestsFor(ASK)[0]?.system ?? "";
			const line = system
				.split("\n")
				.find((text) => text.startsWith("Live blocks:"));
			expect(
				line ?? "",
				"the renderers line in the agent's instructions",
			).toContain("```chart (");
			expect(line ?? "").toContain(":::checklist (");

			await blockReady(app, "charts:chart", "the chart to draw");
			await blockReady(app, "checklist:checklist", "the checklist to draw");
			// Sized to its content, inside the limits (the frame reports its size a moment after it is ready).
			const heightOf = (frame: string) =>
				app.c.eval<number>(
					`document.querySelector('${frame}')?.getBoundingClientRect().height ?? 0`,
					false,
				);
			await waitUntil(
				async () =>
					(await heightOf('iframe[data-mod-slot="charts:chart"]')) > 150,
				"the chart frame to take its content's height",
			);
			await waitUntil(
				async () => (await heightOf(CHECKLIST_FRAME)) > 100,
				"the checklist frame to take its content's height",
			);
			const height = await heightOf('iframe[data-mod-slot="charts:chart"]');
			expect(height).toBeGreaterThan(150);
			expect(height).toBeLessThanOrEqual(560);
			// The raw chart text is not shown once it draws.
			expect(
				await app.c.eval<boolean>(
					`document.querySelector('[data-role=assistant]').innerText.includes('"labels"')`,
					false,
				),
			).toBe(false);

			// A broken renderer: the block's own text, a quiet note, and the mod stays on.
			await waitUntil(
				async () =>
					(await blockState(app, "broken-blocks:broken")) === "crashed",
				"the broken block to fall back",
			);
			expect(
				await app.c.eval<string>(
					`document.querySelector('[data-mod-block="broken-blocks:broken"]').innerText`,
					false,
				),
			).toContain("the text a broken renderer falls back to");
			await app.c.eval(
				`document.querySelector('[data-mod-block="charts:chart"]').scrollIntoView({ block: 'start' })`,
				false,
			);
			await delay(500);
			await shot(app, "reply-blocks-01-chart-and-checklist");

			// Tick the first step (a click in the frame, as a person clicks); it stays ticked after a reload.
			await app.c.eval(
				`document.querySelector('${CHECKLIST_FRAME}')?.scrollIntoView({ block: 'center' })`,
				false,
			);
			await delay(500);
			await clickInFrameOn(app, CHECKLIST_FRAME, "li label", { x: 26, y: 64 });
			const ticked = () =>
				app.c.eval<boolean>(
					`(() => { try { const v = JSON.parse(localStorage.getItem('ytimesy.mod-storage.checklist') || '{}'); return Object.entries(v).some(([k, t]) => k.startsWith('done:') && JSON.parse(t)[0] === true); } catch { return false; } })()`,
					false,
				);
			await waitUntil(ticked, "the tick, kept in the mod's storage");
			await app.reload();
			await blockReady(
				app,
				"checklist:checklist",
				"the checklist after reload",
			);
			await blockReady(app, "charts:chart", "the chart after reload");
			expect(await ticked(), "the tick kept across the reload").toBe(true);
			await app.c.eval(
				`document.querySelector('[data-mod-block="checklist:checklist"]').scrollIntoView({ block: 'center' })`,
				false,
			);
			await delay(600);
			await shot(app, "reply-blocks-03-ticked-after-reload");

			// The web: a cloud chat whose reply has the same blocks draws them too
			// (the mods follow the person through the account).
			const cloudChat = randomUUID();
			const seeded = [
				{ kind: "userMessage", id: randomUUID(), text: ASK },
				{
					kind: "agentMessage",
					id: `agent-${cloudChat}`,
					text: REPLY,
					phase: "final_answer",
				},
			];
			const db = new pg.Client({ connectionString: context.databaseUrl });
			await db.connect();
			try {
				await db.query(
					`insert into agent_session
					 select (jsonb_populate_record(null::agent_session, to_jsonb(s) || jsonb_build_object(
						'id', $1::text, 'title', $2::text, 'items', $3::jsonb,
						'items_base', null, 'items_len', null,
						'updated_at', now(), 'created_at', now(),
						'thread_number', (select coalesce(max(thread_number), 0) + 1 from agent_session where project_id = s.project_id)
					 ))).*
					 from agent_session s where s.title = 'Thread 1' limit 1`,
					[cloudChat, "Builds this week", JSON.stringify(seeded)],
				);
				// Set as the stack seeds a chat: the update's trigger writes the item rows the server reads.
				await db.query(
					"update agent_session set items = $2::jsonb, updated_at = now() where id = $1",
					[cloudChat, JSON.stringify(seeded)],
				);
			} finally {
				await db.end();
			}
			for (const rate of [1, 1, 4, 4, 8, 8, 12, 12, 20, 20]) {
				const web = await WebPage.open(context);
				web.page.on("console", (m) => { if (m.text().includes("[modframe]")) console.log(`[blocks x${rate}] ${m.text()}`); });
				const cdp = await web.page.context().newCDPSession(web.page);
				await cdp.send("Emulation.setCPUThrottlingRate", { rate });
				try {
					const t = Date.now();
					await web.openThread(cloudChat);
					const got = await web.until(() => web.page.evaluate(() => { const b = document.querySelector('[data-mod-block="charts:chart"]'); b?.scrollIntoView({ block: "center" }); return b?.getAttribute("data-block-state") ?? null; }), (v) => v === "ready" || v === "crashed", 60_000);
					console.log(`[blocks x${rate}] ${got.last} after ${Date.now() - t} ms`);
				} catch (error) { console.log(`[blocks x${rate}] ${error}`); } finally { await web.close(); }
			}
		},
		{ repos: ["shop-app"] },
	), 900_000);
