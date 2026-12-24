/**
 * How long a message sent now takes to be read by a turn that runs in the
 * cloud, on the live app as the synthetic test account (docs/testing-live.md).
 * One chat, one turn: a long answer is asked for, and while it is written
 * "stop and say <word>" is sent with Send now. Costs one short model turn.
 *
 *   YTIMESY_TEST_SESSION_TOKEN=... node --import tsx scripts/steer-live.ts [--base https://ytimesy.com] [--shot /tmp/steer.png]
 *
 * Exit 0 only when the word was answered before the long answer was finished.
 */
export {};

const argv = process.argv.slice(2);
const flag = (name: string, fallback: string) => {
	const at = argv.indexOf(name);
	return at >= 0 && argv[at + 1] ? (argv[at + 1] as string) : fallback;
};
const base = flag("--base", "https://ytimesy.com");
const shot = flag("--shot", "");
const token = process.env.YTIMESY_TEST_SESSION_TOKEN;
if (!token) {
	console.error("YTIMESY_TEST_SESSION_TOKEN is not set.");
	process.exit(2);
}
const minted = await fetch(new URL("/api/internal/test-session", base), {
	method: "POST",
	headers: {
		authorization: `Bearer ${token}`,
		"content-type": "application/json",
	},
	body: JSON.stringify({ action: "mint", caller: "steer-live" }),
});
if (!minted.ok) throw new Error(`mint refused (${minted.status})`);
const { cookie } = (await minted.json()) as {
	cookie: { name: string; value: string };
};
const word = `PELICAN${Math.random().toString(36).slice(2, 6).toUpperCase()}`;
const { chromium } = await import("playwright-core");
const browser = await chromium.launch({
	executablePath: process.env.CHROME_PATH || undefined,
	channel: process.env.CHROME_PATH ? undefined : "chrome",
	headless: true,
});
try {
	const context = await browser.newContext({
		viewport: { width: 1440, height: 900 },
	});
	const url = new URL(base);
	await context.addCookies([
		{
			name: cookie.name,
			value: cookie.value,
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
	for (const name of ["Continue", "Reject all"])
		await page
			.getByRole("button", { name })
			.click({ timeout: 2000 })
			.catch(() => {});
	await page.keyboard.press(
		process.platform === "darwin" ? "Meta+Shift+O" : "Control+Shift+O",
	);
	await page.waitForTimeout(2500);
	const composer = page.locator("textarea").first();
	await composer.fill(
		"Write the numbers from 1 to 600, each on its own line as N., with no tools and no other text.",
	);
	await composer.press("Enter");
	const answers = () =>
		page.evaluate(() =>
			[...document.querySelectorAll("[data-role=assistant]")]
				.map((answer) => (answer as HTMLElement).innerText)
				.join("\n"),
		);
	const until = async (
		what: string,
		seen: () => Promise<boolean>,
		ms: number,
	) => {
		const end = Date.now() + ms;
		while (!(await seen())) {
			if (Date.now() > end) throw new Error(`Never saw: ${what}`);
			await page.waitForTimeout(100);
		}
	};
	await until(
		"the long answer being written",
		async () => (await answers()).length > 40,
		180_000,
	);
	await composer.fill(`Stop and say ${word}`);
	await composer.press("Enter");
	const send = page.getByRole("button", { name: "Send queued message" });
	await send.waitFor({ state: "visible", timeout: 15_000 });
	const sentAt = Date.now();
	await send.click();
	await until(
		`the answer ${word}`,
		async () => (await answers()).includes(word),
		180_000,
	);
	const seconds = (Date.now() - sentAt) / 1000;
	const finished = /\b600\b/.test(await answers());
	if (shot) await page.screenshot({ path: shot });
	console.log(
		JSON.stringify({
			secondsFromSendToAnswer: Number(seconds.toFixed(1)),
			longAnswerFinishedFirst: finished,
			chat: new URL(page.url()).pathname,
			at: new Date(sentAt).toISOString(),
		}),
	);
	process.exitCode = finished ? 1 : 0;
} finally {
	await browser.close();
}
