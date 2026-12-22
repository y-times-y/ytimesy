import { readFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createServer as netServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { chromium } from "playwright-core";
import { expect, inject, test } from "vitest";
import { FirstLaunchWatch, SIGN_IN_CARD } from "../first-launch";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's rule of 2026-12-21: a person who downloads the app and opens it
// for the first time (signed out, empty app data) never sees the website's
// front page. The desktop's signed-out page is the sign-in card
// (DesktopWelcome); the front page is the web's. The page itself is sampled
// from the first page the app opens through its settle, every ~50 ms: no front
// page marker at any sample, no address of the marketing site, and the sign-in
// card at the end. The same sampler on a plain browser tab must see the front
// page, which proves the check can detect it.

const SETTLE_MS = 5000;

test("The loading screen the app shows while the page loads holds no front page markup", () => {
	// The window opens on loading.html and replaces it with the app's address;
	// that file is not part of the page the sampler watches (it is gone by the
	// time the debugging port answers), so its own markup is read here.
	const html = readFileSync(
		join(import.meta.dirname, "../../src/loading.html"),
		"utf8",
	);
	expect(html).not.toMatch(
		/landing|AI Software Engineer|href="\/(download|blog)"/,
	);
});

/** The fill of every facet of every logo on the page; a colour that is not defined paints black. */
const LOGO_FILLS = `[...document.querySelectorAll('.brand-mark path')].map((facet) => getComputedStyle(facet).fill)`;

function expectLogoShows(fills: string[]) {
	expect(fills.length, "the page shows the logo").toBeGreaterThan(0);
	expect(fills, "no part of the logo is black on the dark page").not.toContain(
		"rgb(0, 0, 0)",
	);
}

/** Settled: the sign-in card shows. */
const CARD_SHOWS = SIGN_IN_CARD;

async function freePort() {
	return new Promise<number>((done) => {
		const probe = netServer();
		probe.listen(0, "127.0.0.1", () => {
			const port = (probe.address() as { port: number }).port;
			probe.close(() => done(port));
		});
	});
}

/** A server that holds every request for `ms` before passing it to the stack: a slow start. */
async function slowServer(ms: number) {
	const target = new URL(context.origin);
	const server = createServer((req, res) => {
		setTimeout(() => {
			const upstream = request(
				{
					host: target.hostname,
					port: target.port,
					path: req.url,
					method: req.method,
					headers: req.headers,
				},
				(answer) => {
					res.writeHead(answer.statusCode ?? 502, answer.headers);
					answer.pipe(res);
				},
			);
			upstream.on("error", () => res.destroy());
			req.pipe(upstream);
		}, ms);
	});
	const port = await freePort();
	await new Promise<void>((done) => server.listen(port, "127.0.0.1", done));
	return {
		origin: `http://127.0.0.1:${port}`,
		stop: () => new Promise<void>((done) => server.close(() => done())),
	};
}

/** Keeps sampling until `SETTLE_MS` after the first sample, then checks what was seen. */
async function sampledForSettle(watch: FirstLaunchWatch) {
	const first = watch.samples[0]?.t ?? Date.now();
	const wait = first + SETTLE_MS - Date.now();
	if (wait > 0) await delay(wait);
}

function expectNeverLanding(watch: FirstLaunchWatch) {
	const seen = watch.summary();
	console.log(`[e2e] first launch: ${JSON.stringify(seen)}`);
	console.log(
		`[e2e] first launch addresses in order: ${JSON.stringify(watch.navigations)}; first samples: ${JSON.stringify(watch.samples.slice(0, 3))}`,
	);
	expect(seen.count, "the page was sampled").toBeGreaterThan(20);
	expect(seen.landing, "front page markers seen in any sample").toEqual([]);
	expect(seen.marketingPaths, "marketing addresses shown").toEqual([]);
	return seen;
}

test("A first launch, signed out with an empty profile, shows the sign-in card and never the website's front page", () => {
	const watch = new FirstLaunchWatch();
	return journey(
		context,
		"first-launch-signed-out",
		async (app: Desktop) => {
			await sampledForSettle(watch);
			const seen = expectNeverLanding(watch);
			expect(seen.cardSeen, "the sign-in card was shown").toBe(true);
			const last = watch.samples.at(-1);
			expect(last?.card, "the sign-in card shows at the end").toBe(true);
			expectLogoShows(await app.c.eval<string[]>(LOGO_FILLS, false));
		},
		{
			firstLaunch: {
				early: (c) => watch.attach(c),
				settled: CARD_SHOWS,
			},
		},
	);
}, 180_000);

test("A first launch on a slow server (every request held 1.5 s) shows no front page on the way to the sign-in card", async () => {
	const watch = new FirstLaunchWatch();
	const slow = await slowServer(1500);
	try {
		await journey(
			context,
			"first-launch-signed-out-slow",
			async () => {
				await sampledForSettle(watch);
				const seen = expectNeverLanding(watch);
				expect(seen.cardSeen, "the sign-in card was shown").toBe(true);
			},
			{
				firstLaunch: {
					origin: slow.origin,
					early: (c) => watch.attach(c),
					settled: CARD_SHOWS,
				},
			},
		);
	} finally {
		await slow.stop();
	}
}, 240_000);

test("A first launch with the server unreachable shows the offline page, never the front page", async () => {
	const watch = new FirstLaunchWatch();
	const closed = `http://127.0.0.1:${await freePort()}`;
	await journey(
		context,
		"first-launch-signed-out-offline",
		async () => {
			await sampledForSettle(watch);
			const seen = expectNeverLanding(watch);
			expect(seen.cardSeen, "no sign-in card without the server").toBe(false);
			expect(seen.paths, "the offline page showed").toContain("offline.html");
		},
		{
			firstLaunch: {
				origin: closed,
				early: (c) => watch.attach(c),
				// The offline page says so in its own words.
				settled: `location.pathname.endsWith('offline.html')`,
			},
		},
	);
}, 180_000);

/** The signed-in person's session row, to put back: signing out deletes it, and the other journeys use this account. */
async function sessionRow() {
	const token = decodeURIComponent(context.cookie).split(".")[0];
	const client = new pg.Client({ connectionString: context.databaseUrl });
	client.on("error", () => undefined);
	await client.connect();
	const { rows } = await client.query(
		`select to_jsonb(s) as row from auth_session s where token = $1`,
		[token],
	);
	return {
		row: rows[0]?.row as object | undefined,
		restore: async () => {
			const row = rows[0]?.row;
			try {
				if (row)
					await client.query(
						`insert into auth_session select * from jsonb_populate_record(null::auth_session, $1::jsonb) on conflict do nothing`,
						[JSON.stringify(row)],
					);
			} finally {
				await client.end().catch(() => undefined);
			}
		},
	};
}

test("Signing out of a signed-in app shows the sign-in card and never the website's front page", async () => {
	const saved = await sessionRow();
	expect(saved.row, "the signed-in account has a session row").toBeTruthy();
	const watch = new FirstLaunchWatch();
	try {
		await journey(
			context,
			"first-launch-signed-out-after-sign-out",
			async (app: Desktop) => {
				await watch.attach(app.c);
				// Settings, Account, Session, Sign out: the page's own buttons.
				await app.openSidebar();
				await app.c.eval(
					`document.querySelector('[data-slot=sidebar] button.sidebar-account')?.click()`,
					false,
				);
				await until(app, `Boolean(document.querySelector('.settings-nav'))`);
				await app.c.eval(
					`[...document.querySelectorAll('.settings-nav button')].find(b => b.textContent.trim() === 'Account')?.click()`,
					false,
				);
				await until(
					app,
					`Boolean([...document.querySelectorAll('[aria-label=Session] button')].find(b => b.textContent.trim() === 'Sign out'))`,
				);
				await app.c.eval(
					`[...document.querySelectorAll('[aria-label=Session] button')].find(b => b.textContent.trim() === 'Sign out').click()`,
					false,
				);
				await until(app, CARD_SHOWS);
				const signedOutAt = Date.now();
				await delay(Math.max(0, SETTLE_MS - 1000));
				expect(
					watch.samples.filter((sample) => sample.t >= signedOutAt - 3000)
						.length,
				).toBeGreaterThan(20);
				const seen = expectNeverLanding(watch);
				expect(seen.cardSeen, "the sign-in card was shown after sign-out").toBe(
					true,
				);
			},
		);
	} finally {
		await saved.restore();
	}
}, 240_000);

async function until(app: Desktop, expression: string, ms = 60_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (
			await app.c
				.eval<boolean>(`Boolean(${expression})`, false)
				.catch(() => false)
		)
			return;
		await delay(100);
	}
	throw new Error(`Timed out waiting for ${expression}`);
}

test("The same check on a plain browser tab sees the website's front page (the check is real)", async () => {
	const browser = await chromium.launch({
		executablePath:
			process.env.E2E_CHROME ??
			(process.platform === "darwin"
				? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
				: "/usr/bin/google-chrome"),
		headless: true,
	});
	try {
		const page = await (await browser.newContext()).newPage();
		const watch = new FirstLaunchWatch();
		await watch.attachPage(page);
		await page.goto(context.origin, { waitUntil: "domcontentloaded" });
		await delay(SETTLE_MS);
		const seen = watch.summary();
		console.log(`[e2e] plain browser: ${JSON.stringify(seen)}`);
		expect(seen.landing, "front page markers a plain browser sees").toEqual(
			expect.arrayContaining([
				"landing root",
				"hero heading",
				"landing header",
				"headline text",
			]),
		);
		expect(seen.cardSeen, "no sign-in card on the front page").toBe(false);
		expectLogoShows(await page.evaluate<string[]>(LOGO_FILLS));
	} finally {
		await browser.close();
	}
}, 120_000);
