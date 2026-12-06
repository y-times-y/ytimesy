/**
 * Load check on the live app as the synthetic test account (docs/testing-live.md):
 * opens N chats at once, each sends one message, and times the reply. Real turns on
 * the real path (Worker, boxes, model), so it costs a little model spend: keep N small
 * and the model cheap.
 *
 *   YTIMESY_TEST_SESSION_TOKEN=... node --import tsx scripts/load-live.ts --chats 10 [--stagger 300] [--wait 180000] [--base https://ytimesy.com]
 *
 * Prints one JSON line per chat and a summary (reply p50, p90, max, failures) between
 * the printed start and end times, so Worker CPU and request counts for exactly that
 * window can be read from Cloudflare.
 */
export {};

const argv = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = argv.indexOf(name);
	return at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : fallback;
};
const base = flag("--base", "https://ytimesy.com");
/** Where the session is minted (the app's own host); `--base` is where the chats run (e.g. the AWS origin). */
const mintBase = flag("--mint-base", base);
const chats = Number(flag("--chats", "5"));
const stagger = Number(flag("--stagger", "300"));
const waitMs = Number(flag("--wait", "180000"));
/** ms per keystroke; 0 pastes the whole prompt at once (no pre-warm lead time). */
const typeDelay = Number(flag("--type-delay", "70"));
/** --no-send: each user only loads the signed-in app (and reloads it) like someone browsing; no chat is sent. */
const noSend = process.argv.includes("--no-send");
const browseLoads = Number(flag("--browse-loads", "4"));
const browseGap = Number(flag("--browse-gap", "15000"));
/** --trace-requests: with --no-send, print which requests each load makes (path with ids collapsed), to find repeated calls. */
const traceRequests = process.argv.includes("--trace-requests");
/** --followups N: after the first reply, send N more messages in the same chat and time each reply. */
const followups = Number(flag("--followups", "0"));
/** How often the page text is read while waiting for a reply (the reply time is accurate to this). */
const pollMs = Number(flag("--poll-ms", "1000"));
/** "Rail:Model", e.g. "Claude:Claude Haiku 5.5" or "Codex:<model>": chooses it in the picker before sending. */
const modelPick = flag("--model", "");
/**
 * Power-user shape (measured from the owner's last 14 days): --chats is the number of USERS,
 * each opens --per-user chats one after another, --user-gap ms apart (with jitter). Each prompt
 * carries [work N]; the fake model then runs one shell command that sleeps N seconds in the
 * chat's workspace. N comes from --work-mix "seconds:weight,..." (turn lengths: p50 ~40 s, p90 ~300 s).
 */
const perUserChats = Number(flag("--per-user", "1"));
const userGap = Number(flag("--user-gap", "120000"));
const workMix = flag("--work-mix", "");
const workPool = workMix
	? workMix.split(",").flatMap((part) => {
			const [seconds, weight] = part.split(":").map(Number);
			return Array.from({ length: weight || 1 }, () => seconds as number);
		})
	: [];
const pickWork = () =>
	workPool.length
		? (workPool[Math.floor(Math.random() * workPool.length)] as number)
		: 0;
const totalChats = chats * perUserChats;
/** --user-offset N: use load users N+1 to N+chats (fresh ones; the first N are skipped). */
const userOffset = Number(flag("--user-offset", "0"));
/**
 * --burst K: each user's one page fires K chats back to back (a new chat, type, Enter, then --burst-gap ms),
 * without waiting for replies, and keeps the page open --burst-hold ms; results are read from the database.
 * This is how one person has dozens of chats awake and tens of turns running at once.
 */
const burstChats = Number(flag("--burst", "0"));
const burstGap = Number(flag("--burst-gap", "2500"));
const burstHold = Number(flag("--burst-hold", "60000"));
// --lean: each chat opens its own page, sends and closes it, so only the few users sending right now hold a browser
// (100 pages held for 28 minutes took a laptop to load 35 and stalled 58 of 100 users, 2026-12-06).
const lean = process.argv.includes("--lean");
const token = process.env.YTIMESY_TEST_SESSION_TOKEN;
if (!token) {
	console.error("YTIMESY_TEST_SESSION_TOKEN is not set.");
	process.exit(2);
}

/**
 * --users: each chat is its own synthetic load user (ytimesy-load-NNN, made by the
 * seed-load-users action), so many users load the app, not one user many times.
 * Without it every chat is the one test account, as before.
 */
const perUser = process.argv.includes("--users");
const mint = async (body: Record<string, unknown>) => {
	const minted = await fetch(new URL("/api/internal/test-session", mintBase), {
		method: "POST",
		headers: {
			authorization: `Bearer ${token}`,
			"content-type": "application/json",
		},
		body: JSON.stringify(body),
	});
	if (!minted.ok) throw new Error(`mint refused (${minted.status})`);
	return minted.json();
};
type SessionCookie = { cookie: { name: string; value: string } };
const sessions: SessionCookie[] = perUser
	? ((await mint({
			action: "mint-load-sessions",
			caller: "load-live",
			count: chats,
			from: userOffset,
		})) as SessionCookie[])
	: [(await mint({ action: "mint", caller: "load-live" })) as SessionCookie];
const sessionFor = (chat: number) =>
	sessions[perUser ? chat - 1 : 0] as SessionCookie;

const { chromium } = await import("playwright-core");
const browser = await chromium.launch({
	executablePath: process.env.CHROME_PATH || undefined,
	channel: process.env.CHROME_PATH ? undefined : "chrome",
	headless: true,
	// CHROME_ARGS: e.g. --host-resolver-rules="MAP app.example.com 1.2.3.4" for a name this machine cannot resolve yet.
	args: process.env.CHROME_ARGS
		? process.env.CHROME_ARGS.split(/\s+(?=--)/)
		: [],
});

type Result = {
	chat: number;
	ok: boolean;
	replyMs: number | null;
	/** From the first key typed (typing time included). */
	fromFirstKeyMs?: number;
	enterAt?: string;
	seenAt?: string;
	/** --followups: the reply time of each follow-up message in the same chat. */
	followUpMs?: (number | null)[];
	note?: string;
	/** --no-send: milliseconds from navigation to the composer being visible, per load (null: it did not appear). */
	loadsMs?: (number | null)[];
};

async function browse(
	page: import("playwright-core").Page,
	chat: number,
): Promise<Result> {
	const loadsMs: (number | null)[] = [];
	const seen = new Map<string, number>();
	if (traceRequests)
		page.on("request", (request) => {
			const url = new URL(request.url());
			if (url.origin !== new URL(base).origin) return;
			const key = `${request.method()} ${url.pathname.replace(/[0-9a-f]{16,}/g, "<id>")}`;
			seen.set(key, (seen.get(key) ?? 0) + 1);
		});
	const staticCache = new Map<string, number>();
	if (traceRequests)
		page.on("response", (response) => {
			const url = new URL(response.url());
			if (url.origin !== new URL(base).origin) return;
			if (!/\.(js|css|woff2?|png|svg|ico|webp)$/.test(url.pathname)) return;
			const headers = response.headers();
			const key = `${response.status()} cf=${headers["cf-cache-status"] ?? "none"} cache-control=${(headers["cache-control"] ?? "none").slice(0, 40)}`;
			staticCache.set(key, (staticCache.get(key) ?? 0) + 1);
		});
	for (let load = 0; load < browseLoads; load++) {
		if (load > 0) await page.waitForTimeout(browseGap);
		if (traceRequests) {
			seen.clear();
			staticCache.clear();
		}
		const started = Date.now();
		try {
			await page.goto(base, { timeout: 60_000 });
			if (load === 0) {
				// A first visit (every load user) asks for a privacy choice and cookie consent.
				await page
					.getByRole("button", { name: "Continue" })
					.click({ timeout: 3000 })
					.catch(() => {});
				await page
					.getByRole("button", { name: "Reject all" })
					.click({ timeout: 1500 })
					.catch(() => {});
			}
			await page
				.getByLabel("Task description")
				.first()
				.waitFor({ state: "visible", timeout: 60_000 });
			loadsMs.push(Date.now() - started);
			if (traceRequests) {
				await page.waitForTimeout(1500);
				const rows = [...seen].sort((a, b) => b[1] - a[1]);
				console.log(
					`load ${load + 1}: ${rows.reduce((sum, [, n]) => sum + n, 0)} requests to the app: ${rows
						.filter(([key]) => !/\.(js|css|woff2?|png|svg|ico)$/.test(key))
						.slice(0, 14)
						.map(([key, n]) => `${n}x ${key}`)
						.join(" | ")}`,
				);
				console.log(
					`  static files this load: ${[...staticCache].map(([key, n]) => `${n}x ${key}`).join(" | ") || "none seen"}`,
				);
			}
		} catch {
			loadsMs.push(null);
		}
	}
	const good = loadsMs.filter((ms): ms is number => ms !== null);
	return {
		chat,
		ok: good.length === loadsMs.length,
		replyMs: good.length ? Math.max(...good) : null,
		loadsMs,
	};
}

async function one(
	chat: number,
	user = chat,
	workSeconds = 0,
): Promise<Result> {
	const word = `ping${chat}x${Math.random().toString(36).slice(2, 6)}`;
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	try {
		const url = new URL(base);
		await context.addCookies([
			{
				name: sessionFor(user).cookie.name,
				value: sessionFor(user).cookie.value,
				domain: url.hostname,
				path: "/",
				httpOnly: true,
				secure: url.protocol === "https:",
				sameSite: "Lax",
			},
		]);
		const page = await context.newPage();
		if (noSend) return await browse(page, chat);
		await page.goto(base);
		await page.waitForTimeout(4000);
		// A first visit (every load user) asks for a privacy choice and cookie consent.
		await page
			.getByRole("button", { name: "Continue" })
			.click({ timeout: 3000 })
			.catch(() => {});
		await page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 1500 })
			.catch(() => {});
		await page.waitForTimeout(500);
		// The new-chat shortcut is Cmd on a Mac and Ctrl elsewhere.
		await page.keyboard.press(
			process.platform === "darwin" ? "Meta+Shift+O" : "Control+Shift+O",
		);
		await page.waitForTimeout(2500);
		if (modelPick) {
			const [rail, ...rest] = modelPick.split(":");
			const model = rest.join(":");
			await page.getByLabel("Model", { exact: true }).first().click();
			await page.waitForTimeout(1000);
			await page
				.getByLabel(rail as string, { exact: true })
				.first()
				.click();
			await page.waitForTimeout(1000);
			if (model) await page.getByText(model, { exact: false }).first().click();
			await page.waitForTimeout(500);
			await page.keyboard.press("Escape");
		}
		// Typed at human speed: the app prepares the chat's machine when the draft starts.
		const typingStart = Date.now();
		await page
			.getByLabel("Task description")
			.first()
			.pressSequentially(
				`Reply with exactly the word ${word} and nothing else.${workSeconds > 0 ? ` [work ${workSeconds}]` : ""}`,
				{
					delay: typeDelay,
				},
			);
		const t0 = Date.now();
		await page.keyboard.press("Enter");
		const deadline = t0 + waitMs;
		while (Date.now() < deadline) {
			await page.waitForTimeout(pollMs);
			const text = await page.locator("body").innerText();
			const sent = text.indexOf(`exactly the word ${word}`);
			// Only the assistant's reply is the word alone on a line (the title and the prompt are sentences).
			if (text.split("\n").some((line) => line.trim() === word)) {
				const first = {
					chat,
					ok: true,
					replyMs: Date.now() - t0,
					fromFirstKeyMs: Date.now() - typingStart,
					// Wall-clock stamps, to line a chat up with database and log timestamps.
					enterAt: new Date(t0).toISOString(),
					seenAt: new Date().toISOString(),
				};
				if (followups <= 0) return first;
				const followUpMs: (number | null)[] = [];
				for (let k = 1; k <= followups; k++) {
					await page.waitForTimeout(2500);
					const next = `${word}f${k}`;
					const box = page.getByLabel("Task description").first();
					await box.click();
					await box.pressSequentially(
						`Reply with exactly the word ${next} and nothing else.`,
						{ delay: 0 },
					);
					const sentAt = Date.now();
					await page.keyboard.press("Enter");
					let seen: number | null = null;
					while (Date.now() < sentAt + waitMs) {
						await page.waitForTimeout(pollMs);
						const body = await page.locator("body").innerText();
						if (body.split("\n").some((line) => line.trim() === next)) {
							seen = Date.now() - sentAt;
							break;
						}
					}
					followUpMs.push(seen);
					if (seen === null) {
						const labels = await page
							.locator('textarea, [contenteditable="true"], [role="textbox"]')
							.evaluateAll((els) =>
								els.map((e) => e.getAttribute("aria-label") ?? e.tagName),
							)
							.catch(() => []);
						const tail = (
							await page
								.locator("body")
								.innerText()
								.catch(() => "")
						)
							.replace(/\s+/g, " ")
							.slice(-260);
						return {
							...first,
							followUpMs,
							note: `follow-up ${k} got no reply; composers: ${JSON.stringify(labels)}; page tail: ${tail}`,
						};
					}
				}
				return { ...first, followUpMs };
			}
			// Only after this chat's own prompt is on the page: before that, the sidebar's
			// older failed chats would count as this chat's failure.
			if (
				sent >= 0 &&
				/Your last turn failed|went wrong|API connection changed/i.test(
					text.slice(sent + 1),
				)
			)
				return { chat, ok: false, replyMs: null, note: "error text on page" };
		}
		const tail = (
			await page
				.locator("body")
				.innerText()
				.catch(() => "")
		).replace(/\s+/g, " ");
		return {
			chat,
			ok: false,
			replyMs: null,
			note: `timeout: ${tail.slice(Math.max(0, tail.indexOf(word) - 80), tail.indexOf(word) + 400)}`,
		};
	} catch (error) {
		return {
			chat,
			ok: false,
			replyMs: null,
			note: String(error).slice(0, 120),
		};
	} finally {
		await context.close();
	}
}

async function burst(
	user: number,
): Promise<{ user: number; sent: number; note?: string; page?: string }> {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	let sent = 0;
	let seen: import("playwright-core").Page | undefined;
	try {
		const url = new URL(base);
		await context.addCookies([
			{
				name: sessionFor(user).cookie.name,
				value: sessionFor(user).cookie.value,
				domain: url.hostname,
				path: "/",
				httpOnly: true,
				secure: url.protocol === "https:",
				sameSite: "Lax",
			},
		]);
		const page = await context.newPage();
		await page.goto(base);
		await page.waitForTimeout(4000);
		await page
			.getByRole("button", { name: "Continue" })
			.click({ timeout: 3000 })
			.catch(() => {});
		await page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 1500 })
			.catch(() => {});
		await page.waitForTimeout(500);
		for (let k = 0; k < burstChats; k++) {
			await page.keyboard.press(
				process.platform === "darwin" ? "Meta+Shift+O" : "Control+Shift+O",
			);
			await page.waitForTimeout(1500);
			if (modelPick && k === 0) {
				const [rail, ...rest] = modelPick.split(":");
				await page.getByLabel("Model", { exact: true }).first().click();
				await page.waitForTimeout(800);
				await page
					.getByLabel(rail as string, { exact: true })
					.first()
					.click();
				await page.waitForTimeout(800);
				if (rest.length)
					await page
						.getByText(rest.join(":"), { exact: false })
						.first()
						.click();
				await page.waitForTimeout(400);
				await page.keyboard.press("Escape");
			}
			const word = `burst${user}x${k}x${Math.random().toString(36).slice(2, 5)}`;
			const box = page.getByLabel("Task description").first();
			await box.click({ timeout: 8000 });
			await box.pressSequentially(
				`Reply with exactly the word ${word} and nothing else. [work ${pickWork()}]`,
				{ delay: 0 },
			);
			await page.keyboard.press("Enter");
			sent++;
			await page.waitForTimeout(burstGap);
		}
		await page.waitForTimeout(burstHold);
		return { user, sent };
	} catch (error) {
		const page = seen
			? await seen
					.locator("body")
					.innerText({ timeout: 3000 })
					.then((text) => text.replace(/\s+/g, " ").slice(0, 220))
					.catch(() => "")
			: "";
		return { user, sent, note: String(error).slice(0, 100), page };
	} finally {
		await context.close();
	}
}

/** One user's chats in lean mode: a fresh page per chat, closed as soon as the send has gone out. */
async function leanBurst(
	user: number,
): Promise<{ user: number; sent: number; note?: string; page?: string }> {
	let sent = 0;
	const url = new URL(base);
	try {
		for (let k = 0; k < burstChats; k++) {
			const context = await browser.newContext({
				viewport: { width: 1280, height: 800 },
			});
			try {
				await context.addCookies([
					{
						name: sessionFor(user).cookie.name,
						value: sessionFor(user).cookie.value,
						domain: url.hostname,
						path: "/",
						httpOnly: true,
						secure: url.protocol === "https:",
						sameSite: "Lax",
					},
				]);
				// Pictures, fonts and media change nothing a send depends on.
				await context.route("**/*", (route) =>
					["image", "font", "media"].includes(route.request().resourceType())
						? route.abort()
						: route.continue(),
				);
				const page = await context.newPage();
				await page.goto(base, { timeout: 45000 });
				await page.waitForTimeout(4000);
				await page
					.getByRole("button", { name: "Continue" })
					.click({ timeout: 2000 })
					.catch(() => {});
				await page
					.getByRole("button", { name: "Reject all" })
					.click({ timeout: 1500 })
					.catch(() => {});
				await page.waitForTimeout(500);
				await page.keyboard.press(
					process.platform === "darwin" ? "Meta+Shift+O" : "Control+Shift+O",
				);
				await page.waitForTimeout(1500);
				if (modelPick) {
					const [rail, ...rest] = modelPick.split(":");
					await page.getByLabel("Model", { exact: true }).first().click();
					await page.waitForTimeout(600);
					await page
						.getByLabel(rail as string, { exact: true })
						.first()
						.click();
					await page.waitForTimeout(600);
					if (rest.length)
						await page
							.getByText(rest.join(":"), { exact: false })
							.first()
							.click();
					await page.waitForTimeout(300);
					await page.keyboard.press("Escape");
				}
				const word = `burst${user}x${k}x${Math.random().toString(36).slice(2, 5)}`;
				const box = page.getByLabel("Task description").first();
				await box.click({ timeout: 15000 });
				await box.pressSequentially(
					`Reply with exactly the word ${word} and nothing else. [work ${pickWork()}]`,
					{ delay: 0 },
				);
				await page.keyboard.press("Enter");
				sent++;
				// The send is a request the page makes; give it time to leave before the page is closed.
				await page.waitForTimeout(7000);
				if (process.env.LEAN_DEBUG)
					await page
						.screenshot({
							path: `${process.env.LEAN_DEBUG}/lean-${user}-${k}.png`,
						})
						.catch(() => {});
			} finally {
				await context.close();
			}
			if (k < burstChats - 1) await new Promise((r) => setTimeout(r, burstGap));
		}
		return { user, sent };
	} catch (error) {
		return { user, sent, note: String(error).slice(0, 100) };
	}
}

const started = new Date();
if (burstChats > 0) {
	console.log(
		`burst start ${started.toISOString()} users ${chats} chats each ${burstChats}`,
	);
	const bursts = await Promise.all(
		Array.from({ length: chats }, async (_, i) => {
			await new Promise((r) => setTimeout(r, i * stagger));
			const result = await (lean ? leanBurst(i + 1) : burst(i + 1));
			console.log(JSON.stringify(result));
			return result;
		}),
	);
	await browser.close();
	console.log(
		JSON.stringify({
			burst: true,
			window: { start: started.toISOString(), end: new Date().toISOString() },
			users: chats,
			sent: bursts.reduce((sum, r) => sum + r.sent, 0),
			usersWithProblems: bursts.filter((r) => r.note).length,
		}),
	);
	process.exit(0);
}
console.log(
	`window start ${started.toISOString()} users ${chats} chats ${totalChats}`,
);
const results = (
	await Promise.all(
		Array.from({ length: chats }, async (_, i) => {
			await new Promise((r) => setTimeout(r, i * stagger));
			// One user's chats start one after another; each stays open until its reply, like a user watching it.
			return Promise.all(
				Array.from({ length: perUserChats }, async (_, k) => {
					if (k > 0)
						await new Promise((r) =>
							setTimeout(r, k * userGap * (0.7 + Math.random() * 0.6)),
						);
					const result = await one(i * perUserChats + k + 1, i + 1, pickWork());
					console.log(JSON.stringify(result));
					return result;
				}),
			);
		}),
	)
).flat();
const ended = new Date();
await browser.close();
if (noSend) {
	const all = results.flatMap((r) => r.loadsMs ?? []);
	const good = all
		.filter((ms): ms is number => ms !== null)
		.sort((a, b) => a - b);
	const at = (q: number) =>
		good.length
			? (good[
					Math.min(good.length - 1, Math.floor(q * good.length))
				] as number) / 1000
			: null;
	console.log(
		JSON.stringify({
			mode: "page loads only",
			window: { start: started.toISOString(), end: ended.toISOString() },
			users: chats,
			loads: all.length,
			failedLoads: all.length - good.length,
			usersWithAFailedLoad: results.filter((r) => !r.ok).length,
			loadSeconds: {
				p50: at(0.5),
				p90: at(0.9),
				p99: at(0.99),
				max: good.length ? (good[good.length - 1] as number) / 1000 : null,
			},
		}),
	);
	process.exit(all.length === good.length ? 0 : 1);
}
const times = results
	.filter((r) => r.ok)
	.map((r) => r.replyMs as number)
	.sort((a, b) => a - b);
const pick = (q: number) =>
	times.length
		? times[Math.min(times.length - 1, Math.floor(q * times.length))]
		: null;
console.log(
	JSON.stringify({
		window: { start: started.toISOString(), end: ended.toISOString() },
		users: chats,
		chats: totalChats,
		ok: times.length,
		failed: totalChats - times.length,
		replySeconds: {
			p50: pick(0.5) && (pick(0.5) as number) / 1000,
			p90: pick(0.9) && (pick(0.9) as number) / 1000,
			max: times.length ? (times[times.length - 1] as number) / 1000 : null,
		},
	}),
);
process.exit(times.length === totalChats ? 0 : 1);
