import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";
import { openModsSettings, waitUntil } from "../mods";

const context = inject("e2e");

// The owner's decision (2026-12-20): the Usage tab shows what the person spent
// in total, in the cloud and on their computer. A chat only this computer
// holds has no server record, so the app reads its tokens from its own store
// and the tab merges them in, without sending anything off the computer.

async function openUsage(app: Desktop) {
	await app.openSidebar();
	await app.c.eval(
		`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.settings-nav'))`,
				false,
			),
		"Settings",
	);
	await app.c.eval(
		`[...document.querySelectorAll('.settings-nav button')].find(b => /^usage$/i.test(b.textContent.trim()))?.click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('.usage-report-figures'))`,
				false,
			),
		"the token report",
	);
}

/** The report's headline: tokens spent and turns, as shown. */
const headline = (app: Desktop) =>
	app.c.eval<{ tokens: string; turns: number; text: string }>(
		`(() => {
			const figures = [...document.querySelectorAll('.usage-report-figures > div')];
			const of = (label) => figures.find((f) => f.textContent.includes(label))?.querySelector('strong')?.textContent ?? '';
			return {
				tokens: of('tokens spent'),
				turns: Number(of('turns')),
				text: document.querySelector('.usage-report')?.textContent ?? '',
			};
		})()`,
		false,
	);

test("a chat kept only on this computer is counted in the Usage tab, once, with the total in one number", () =>
	journey(
		context,
		"usage-local-chats",
		async (app) => {
			await app.addProjectFromFolder();
			const first = await app.startChat("Usage local one", { model: 0 });
			await app.waitForReply(first.chatId, "Usage local one");
			await app.send("Usage local two");
			await app.waitForReply(first.chatId, "Usage local two");

			await openUsage(app);
			// The two sends, and whatever else ran on the computer (the project's Super agent may wake).
			await waitUntil(async () => (await headline(app)).turns >= 2, "turns");
			// Let the Super agent's wake-ups (their own turns, counted too) finish.
			await delay(8000);
			await app.reload();
			await openUsage(app);
			await waitUntil(async () => (await headline(app)).turns >= 2, "turns");
			const shown = await headline(app);
			expect(shown.tokens, "tokens are counted").not.toBe("0");
			expect(shown.text).toContain("This computer");
			expect(shown.text).not.toContain("By where it ran");
			expect(shown.text).toContain("on your computer");

			// The tab in the app's own dark look, then in the light one (a theme
			// mod: Calm light); pictures are kept under E2E_SHOTS.
			const picture = async (scheme: string) => {
				await app.c.eval(
					"document.querySelector('.usage-report')?.scrollIntoView()",
					false,
				);
				await delay(600);
				await app.shot(`usage-tab-${scheme}`);
			};
			await picture("dark");
			await openModsSettings(app);
			await app.c.eval(
				`[...document.querySelectorAll('[data-mods-example="calm-light"] button')].find(b => b.textContent.trim() === 'Add').click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.documentElement.getAttribute("data-app-scheme") === "light"`,
						false,
					),
				"the light look",
				30_000,
			);
			await app.c.eval(
				`[...document.querySelectorAll('.settings-nav button')].find(b => /^usage$/i.test(b.textContent.trim()))?.click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('.usage-report-figures'))`,
						false,
					),
				"the token report in the light look",
			);
			await picture("light");

			// The tab reopened after a reload reads the same history: nothing counts twice.
			await app.reload();
			await openUsage(app);
			await waitUntil(
				async () => (await headline(app)).turns === shown.turns,
				`the same ${shown.turns} turns after a reload`,
			);
			expect((await headline(app)).tokens).toBe(shown.tokens);
		},
		{ repos: ["stick-app"] },
	));

// A computer chat the server also holds (the second user is not on the
// local-only rollout, so the turn is registered and finalized with its token
// counts): the server counts it, the app's own sum skips it, the tab shows it once.
test("a computer chat the server also holds is counted once, by the server, and not again from the computer's store", async () => {
	const profile = join(context.root, "profile-second-user");
	await pairBaseProfile(context, profile, context.cookie2);
	await journey(
		{ ...context, baseProfile: profile },
		"usage-server-held",
		async (app) => {
			const chat = await app.startChatInAddedFolder("Usage held one");
			await app.waitForReply(chat.chatId, "Usage held one");

			const db = new pg.Client({ connectionString: context.databaseUrl });
			await db.connect();
			const token = decodeURIComponent(context.cookie2).split(".")[0];
			const { rows: owner } = await db.query(
				`select "userId" from auth_session where token=$1`,
				[token],
			);
			const userId = owner[0]?.userId as string;
			let held: { turns: number; tokens: number };
			try {
				await waitUntil(async () => {
					const { rows } = await db.query(
						`select coalesce(sum(turns),0)::int as turns, coalesce(sum(input_tokens+output_tokens),0)::int as tokens
						 from usage_daily where user_id=$1`,
						[userId],
					);
					held = rows[0];
					return held.turns >= 1 && held.tokens > 0;
				}, "the server's usage row for the computer turn");
				const { rows } = await db.query(
					`select count(*)::int as n from api_turn where executor='device' and user_id=$1`,
					[userId],
				);
				expect(
					rows[0].n,
					"the turn is registered with the server",
				).toBeGreaterThanOrEqual(1);
			} finally {
				await db.end();
			}

			// The app's own sum leaves it out: the chat is not local-only.
			const local = await app.c.eval<{ rows: unknown[] }>(
				"window.ytimesyDesktop.chats.usage()",
			);
			expect(local.rows, "nothing local-only to add").toEqual([]);

			await openUsage(app);
			await waitUntil(
				async () => (await headline(app)).turns === held.turns,
				`the tab shows the server's ${held.turns} turns, once`,
			);
			expect((await headline(app)).text).not.toContain("This computer");
		},
		{ repos: ["stick-app"], env: () => ({ YTIMESY_LOCAL_ONLY: "" }) },
	);
});
