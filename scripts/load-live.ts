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
/** "Rail:Model", e.g. "Claude:Claude Haiku 5.5" or "Codex:<model>": chooses it in the picker before sending. */
const modelPick = flag("--model", "");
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
	note?: string;
};

async function one(chat: number): Promise<Result> {
	const word = `ping${chat}x${Math.random().toString(36).slice(2, 6)}`;
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	try {
		const url = new URL(base);
		await context.addCookies([
			{
				name: sessionFor(chat).cookie.name,
				value: sessionFor(chat).cookie.value,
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
				`Reply with exactly the word ${word} and nothing else.`,
				{
					delay: typeDelay,
				},
			);
		const t0 = Date.now();
		await page.keyboard.press("Enter");
		const deadline = t0 + waitMs;
		while (Date.now() < deadline) {
			await page.waitForTimeout(1000);
			const text = await page.locator("body").innerText();
			const sent = text.indexOf(`exactly the word ${word}`);
			// Only the assistant's reply is the word alone on a line (the title and the prompt are sentences).
			if (text.split("\n").some((line) => line.trim() === word))
				return {
					chat,
					ok: true,
					replyMs: Date.now() - t0,
					fromFirstKeyMs: Date.now() - typingStart,
					// Wall-clock stamps, to line a chat up with database and log timestamps.
					enterAt: new Date(t0).toISOString(),
					seenAt: new Date().toISOString(),
				};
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

const started = new Date();
console.log(`window start ${started.toISOString()} chats ${chats}`);
const results = await Promise.all(
	Array.from({ length: chats }, async (_, i) => {
		await new Promise((r) => setTimeout(r, i * stagger));
		const result = await one(i + 1);
		console.log(JSON.stringify(result));
		return result;
	}),
);
const ended = new Date();
await browser.close();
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
		chats,
		ok: times.length,
		failed: chats - times.length,
		replySeconds: {
			p50: pick(0.5) && (pick(0.5) as number) / 1000,
			p90: pick(0.9) && (pick(0.9) as number) / 1000,
			max: times.length ? (times[times.length - 1] as number) / 1000 : null,
		},
	}),
);
process.exit(times.length === chats ? 0 : 1);
