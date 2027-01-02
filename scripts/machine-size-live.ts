/**
 * Grows a real cloud machine on the live app, as the synthetic test account
 * (docs/testing-live.md): a new thread asks its machine how much memory it
 * has, Large is picked beside the model, and the same machine is asked again.
 * Two short turns. Runs from the "Live check" workflow (check: machine-size).
 *
 *   YTIMESY_TEST_SESSION_TOKEN=... node --import tsx scripts/machine-size-live.ts [--base https://ytimesy.com] [--artifacts dir]
 *
 * Exit 0 only when the machine itself says it grew. Never prints a secret.
 */
import { parseArgs } from "node:util";
import { chromium, type Page } from "playwright-core";
import { machineSize } from "../src/domain/machine-size";
import {
	COMPOSER,
	FIRST_MODELS,
	keepEvidence,
	mint,
	openSidebar,
	PROBLEMS,
	pickModel,
	send,
} from "./after-deploy-journeys";

const { values } = parseArgs({
	options: {
		base: { type: "string", default: "https://ytimesy.com" },
		artifacts: { type: "string", default: "after-deploy-artifacts" },
	},
});
const token = process.env.YTIMESY_TEST_SESSION_TOKEN;
if (!token) {
	console.error("YTIMESY_TEST_SESSION_TOKEN is not set.");
	process.exit(2);
}

const SIZE_BUTTON = '[data-control="machine-size"]';
const REPLY_MS = 180_000;

/** The machine's own memory in MB, and a file's word that only this machine has. */
async function askMachine(page: Page, tag: string, command: string) {
	await send(
		page,
		`Run this shell command and reply with only the line it prints: ${command} echo "${tag}-$(awk '/MemTotal/{print int($2/1024)}' /proc/meminfo)-$(cat ~/.${WORD} 2>/dev/null)"`,
	);
	const line = new RegExp(`${tag}-(\\d+)-(\\w*)`);
	const end = Date.now() + REPLY_MS;
	while (Date.now() < end) {
		const replies = await page
			.locator("[data-role=assistant]:not([data-streaming])")
			.allInnerTexts();
		const found = replies
			.map((reply) => line.exec(reply))
			.find((match) => match !== null);
		if (found) return { memory: Number(found[1]), word: found[2] };
		const problem = await page
			.locator(PROBLEMS)
			.last()
			.innerText({ timeout: 500 })
			.catch(() => null);
		if (problem) throw new Error(`The chat showed: ${problem.slice(0, 200)}`);
		await page.waitForTimeout(1_000);
	}
	throw new Error(`No answer from the machine in ${REPLY_MS / 1_000} s.`);
}

const WORD = `grow${Math.random().toString(36).slice(2, 8)}`;
/** Linux reports a little less than the machine was given. */
const holds = (memory: number, size: "medium" | "large") =>
	memory > machineSize(size).memory * 0.85 &&
	memory <= machineSize(size).memory;

const minted = await mint({
	base: values.base,
	token,
	caller: "machine-size-live",
	artifacts: values.artifacts,
});
if (!("session" in minted) || !minted.session) {
	console.error(`No test session: ${minted.fault?.detail}`);
	process.exit(2);
}
const browser = await chromium.launch({
	executablePath: process.env.CHROME_PATH || undefined,
	channel: process.env.CHROME_PATH ? undefined : "chrome",
});
const context = await browser.newContext({
	viewport: { width: 1440, height: 900 },
});
const base = new URL(values.base);
await context.addCookies([
	{
		...minted.session.cookie,
		domain: base.hostname,
		path: "/",
		httpOnly: true,
		secure: base.protocol === "https:",
		sameSite: "Lax",
	},
]);
await context.addInitScript(() => {
	try {
		localStorage.setItem("ytimesy.replay-consent", "declined");
	} catch {}
});
const page = await context.newPage();
try {
	await page.goto(values.base, { waitUntil: "domcontentloaded" });
	await page.locator(COMPOSER).first().waitFor({ timeout: 30_000 });
	await page.waitForTimeout(1_500);
	await openSidebar(page);
	await page.locator(".sidebar-section-add").first().click();
	await page.waitForURL((url) => url.pathname.includes("/thread/"));
	await page.waitForTimeout(1_500);
	await pickModel(page, FIRST_MODELS);

	const before = await askMachine(page, "before", `echo ${WORD} > ~/.${WORD};`);
	console.log(`before: ${before.memory} MB`);
	if (!holds(before.memory, "medium"))
		throw new Error(`A new thread's machine has ${before.memory} MB.`);

	const button = page.locator(SIZE_BUTTON).first();
	await button.click();
	await page.getByRole("option", { name: /large/i }).first().click();
	await page.waitForFunction(
		(selector) =>
			/: Large,/.test(
				document.querySelector(selector)?.getAttribute("aria-label") ?? "",
			),
		SIZE_BUTTON,
		{ timeout: 10_000 },
	);

	const after = await askMachine(page, "after", "");
	console.log(
		`after: ${after.memory} MB, same machine: ${after.word === WORD}`,
	);
	if (!holds(after.memory, "large"))
		throw new Error(`Large was picked; the machine has ${after.memory} MB.`);
	if (after.word !== WORD)
		throw new Error("The thread's files did not come along.");

	await page.reload({ waitUntil: "domcontentloaded" });
	await button.waitFor({ timeout: 30_000 });
	const label = await button.getAttribute("aria-label");
	if (!label?.includes(": Large,"))
		throw new Error(`After a reload the button says "${label}".`);
	console.log("The machine grew, kept its files, and the button remembers it.");
	await keepEvidence(page, values.artifacts, "machine-size");
} catch (error) {
	await keepEvidence(page, values.artifacts, "machine-size-failed");
	console.error(error instanceof Error ? error.message : error);
	process.exitCode = 1;
} finally {
	await browser.close();
}
