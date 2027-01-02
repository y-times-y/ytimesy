/**
 * The paths of the after-deploy check, driven in headless Chrome on the live
 * site as the synthetic test account (docs/testing-live.md). Model turns run
 * on the test account's ChatGPT subscription connection: a few one-word
 * replies per run, never an API key.
 *
 * Each path is a short thing a person does and sees. A path whose
 * prerequisite failed is not tried ("blocked"). On a failure the page's
 * screenshot and text are kept in the artifacts folder; no secret is ever
 * printed (the session cookie is only handed to the browser).
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright-core";
import {
	blockedBy,
	CHECK_PATHS,
	type CheckRun,
	collectByScrolling,
	missingReply,
	type PathId,
	type PathOutcome,
	problemAfterMessage,
	replyHolds,
} from "./after-deploy-plan";

/** The models the check picks, by preference: the first cheap one the account lists. */
export const FIRST_MODELS = [
	"GPT-6 Luna",
	"GPT-6.1 Terra",
	"GPT-6.1 Sol",
	"GPT-6.2 Sol",
] as const;
export const SECOND_MODELS = [
	"GPT-6.1 Sol",
	"GPT-6.2 Sol",
	"GPT-6.1 Terra",
	"GPT-6 Luna",
] as const;

/** "GPT-6.1-Sol", "gpt-6.1-sol" and "GPT-6.1 Sol" are one model. */
export function modelKey(label: string) {
	return label
		.toLowerCase()
		.replace(/^.*\//, "")
		.replace(/[\s_-]+/g, "")
		.trim();
}

/**
 * The first list that has a wanted model: the one already shown, else each
 * provider's in turn. `seen` is every model read, for the failure's message.
 */
export async function findInProviders(
	shown: readonly string[],
	providers: number,
	open: (index: number) => Promise<readonly string[]>,
	wanted: (labels: readonly string[]) => boolean,
) {
	let offered = shown;
	const seen = new Set(shown);
	for (let index = 0; index < providers && !wanted(offered); index++) {
		offered = await open(index);
		for (const label of offered) seen.add(label);
	}
	return { offered, seen: [...seen] };
}

/** The first preferred model the picker offers (and not `except`), as the picker labels it. */
export function chooseModel(
	offered: readonly string[],
	preferred: readonly string[],
	except?: string,
): string | null {
	for (const want of preferred) {
		const found = offered.find(
			(label) =>
				modelKey(label) === modelKey(want) &&
				(!except || modelKey(label) !== modelKey(except)),
		);
		if (found) return found;
	}
	return null;
}

export type JourneyOptions = {
	readonly base: string;
	readonly token: string;
	readonly caller: string;
	readonly artifacts: string;
	/** How long a one-word reply may take. */
	readonly replyTimeoutMs?: number;
	readonly log?: (line: string) => void;
	/** Paths to leave out (marked skipped), e.g. model turns on a target with no model connection. */
	readonly skip?: readonly PathId[];
};

export type JourneyResult = CheckRun & {
	/** Things a person should know that do not fail a path. */
	readonly warnings?: readonly string[];
	readonly turns: number;
	readonly build: string | null;
};

class PathFailure extends Error {}
const fail = (message: string): never => {
	throw new PathFailure(message);
};

/** Mints a 15-minute session for the test account; a refusal says whose fault it is. */
export async function mint(options: JourneyOptions) {
	let response: Response;
	try {
		response = await fetch(
			new URL("/api/internal/test-session", options.base),
			{
				method: "POST",
				headers: {
					authorization: `Bearer ${options.token}`,
					"content-type": "application/json",
				},
				body: JSON.stringify({ action: "mint", caller: options.caller }),
				signal: AbortSignal.timeout(30_000),
			},
		);
	} catch (error) {
		return {
			fault: {
				kind: "site" as const,
				detail: `the test session request did not answer (${error instanceof Error ? error.name : "error"})`,
			},
		};
	}
	if (
		response.status === 429 ||
		response.status === 404 ||
		response.status === 400
	)
		return {
			fault: {
				kind: "check" as const,
				detail:
					response.status === 429
						? "the test session is rate limited (30 an hour)"
						: response.status === 404
							? "the test session token was refused (404): the token or the site's YTIMESY_TEST_SESSION_TOKEN_SHA256 changed"
							: `the test session was refused (${response.status})`,
			},
		};
	if (!response.ok)
		return {
			fault: {
				kind: "site" as const,
				detail: `the test session answered ${response.status}`,
			},
		};
	const session = (await response.json()) as {
		cookie: { name: string; value: string };
	};
	return { session };
}

export const COMPOSER = "textarea";
const words = () => {
	const tag = Math.random().toString(36).slice(2, 6);
	return {
		first: `alpha${tag}`,
		second: `bravo${tag}`,
		stopped: `charlie${tag}`,
		superAgent: `delta${tag}`,
	};
};

export async function openSidebar(page: Page) {
	await page.evaluate(() => {
		if (document.documentElement.dataset.sidebar !== "open")
			(
				document.querySelector(".left-sidebar-toggle") as HTMLElement | null
			)?.click();
	});
	await page.waitForTimeout(400);
}

/** Dismisses the cookie banner (it covers the composer's corner). */
async function dismissBanner(page: Page) {
	const reject = page.getByRole("button", { name: "Reject all" });
	if (await reject.count().catch(() => 0))
		await reject
			.first()
			.click({ timeout: 2000 })
			.catch(() => {});
}

/** The subscriptions in the model menu's rail (ChatGPT, Claude, ...). */
const PROVIDERS =
	'nav[aria-label="Model providers"] button.model-provider-subscription';

export async function pickModel(
	page: Page,
	preferred: readonly string[],
	except?: string,
) {
	const trigger = page.locator("#session-harness-select").first();
	await trigger.waitFor({ state: "visible", timeout: 20_000 });
	await trigger.click();
	const options = page.locator("[data-model-option]");
	const listed = async () => {
		await options
			.first()
			.waitFor({ state: "visible", timeout: 15_000 })
			.catch(() => fail("the model picker listed no models"));
		return options.evaluateAll((all) =>
			all.map(
				(e) =>
					((e as HTMLElement).title || e.textContent || "")
						.split(" · ")[0]
						?.trim() ?? "",
			),
		);
	};
	// The menu lists one provider at a time and opens on the one used last, so
	// a model missing from the first list may be in the next.
	const providers = page.locator(PROVIDERS);
	const { offered, seen } = await findInProviders(
		await listed(),
		await providers.count(),
		async (index) => {
			await providers.nth(index).click();
			await page.waitForTimeout(300);
			return listed();
		},
		(labels) => chooseModel(labels, preferred, except) !== null,
	);
	const label = chooseModel(offered, preferred, except);
	if (!label) {
		await page.keyboard.press("Escape");
		return fail(
			`none of ${preferred.join(", ")} is offered (the picker lists ${seen.join(", ") || "nothing"}); is the test account's ChatGPT subscription connected?`,
		);
	}
	const index = offered.indexOf(label);
	await options.nth(index).click();
	await page.waitForTimeout(300);
	if (await page.locator("[aria-label='Choose model']").count())
		await page.keyboard.press("Escape");
	await page.waitForTimeout(300);
	const shown = ((await trigger.textContent()) ?? "").trim();
	if (modelKey(shown) !== modelKey(label))
		fail(`picked ${label}, but the composer shows ${shown || "nothing"}`);
	return label;
}

/** Error notices and model-unavailable cards. */
export const PROBLEMS =
	"[data-kind=error], section[aria-label='Model unavailable']";

export async function send(page: Page, text: string) {
	const composer = page.locator(COMPOSER).first();
	await composer.waitFor({ state: "visible", timeout: 20_000 });
	await composer.fill(text);
	await composer.press("Enter");
	await page
		.waitForFunction((t) => document.body.innerText.includes(t), text, {
			timeout: 15_000,
		})
		.catch(() => fail(`the message did not show after sending`));
}

/** Waits for a finished reply that contains `word`; fails early on the chat's error notice. */
async function waitForReply(page: Page, word: string, timeoutMs: number) {
	const end = Date.now() + timeoutMs;
	let lastReply: string | null = null;
	while (Date.now() < end) {
		const state = await page.evaluate(
			([problems]) => {
				const replies = [
					...document.querySelectorAll("[data-role=assistant]"),
				] as HTMLElement[];
				const asked = [...document.querySelectorAll("[data-role=user]")].at(-1);
				return {
					finished: replies
						.filter((r) => !r.dataset.streaming)
						.map((r) => r.innerText),
					// What came after the message just sent, finished or not.
					answers: replies
						.filter(
							(r) =>
								asked &&
								asked.compareDocumentPosition(r) &
									Node.DOCUMENT_POSITION_FOLLOWING,
						)
						.map((r) => r.innerText),
					// Messages and errors, in the order the chat shows them.
					rows: (
						[
							...document.querySelectorAll(`[data-role=user], ${problems}`),
						] as HTMLElement[]
					).map((e) => ({
						kind: e.dataset.role === "user" ? "user" : "problem",
						text: e.innerText.trim().slice(0, 200),
					})) as { kind: "user" | "problem"; text: string }[],
				};
			},
			[PROBLEMS] as const,
		);
		if (state.finished.some((reply) => replyHolds(reply, word))) return;
		lastReply = state.answers.at(-1) ?? lastReply;
		const problem = problemAfterMessage(state.rows, word);
		if (problem) fail(`the chat showed an error: ${problem}`);
		await page.waitForTimeout(1000);
	}
	fail(missingReply(word, lastReply, timeoutMs));
}

/** What the open chat shows once it settles: its messages and stop notices, in order. */
async function transcript(page: Page) {
	await page
		.locator(COMPOSER)
		.first()
		.waitFor({ state: "visible", timeout: 30_000 })
		.catch(() => fail("the chat has no composer"));
	await page
		.locator("[data-role=user]")
		.first()
		.waitFor({ state: "visible", timeout: 30_000 })
		.catch(() => {});
	await page.waitForTimeout(2500);
	// A long transcript renders only the rows near the view: scroll to the top
	// until no new message appears, then back to the end.
	const messages = await collectByScrolling({
		read: () =>
			page.evaluate(() =>
				[
					...document.querySelectorAll(
						"[data-role=user], [data-role=assistant], [data-kind=stopped]",
					),
				].map(
					(e) =>
						`${e.getAttribute("data-role") ?? e.getAttribute("data-kind")}: ${(e as HTMLElement).innerText.trim().toLowerCase().slice(0, 200)}`,
				),
			),
		scrollToTop: () =>
			page.evaluate(() => {
				const list = document.querySelector(".session-timeline");
				if (list) list.scrollTop = 0;
			}),
		pause: () => page.waitForTimeout(700),
	});
	await page.evaluate(() => {
		const list = document.querySelector(".session-timeline");
		if (list) list.scrollTop = list.scrollHeight;
	});
	return messages;
}

async function chatIdOf(page: Page) {
	return new URL(page.url()).pathname.split("/thread/")[1] ?? "";
}

/** The model the sidebar lists for a chat (the model its last message asked for). */
async function listedModel(page: Page, chatId: string) {
	await openSidebar(page);
	return page.evaluate(
		(id) =>
			document
				.querySelector(
					`li.sidebar-chat-row[data-chat-id="${id}"] [data-meta=model]`,
				)
				?.getAttribute("title") ?? null,
		chatId,
	);
}

export async function keepEvidence(
	page: Page | null,
	dir: string,
	label: string,
) {
	if (!page) return;
	try {
		mkdirSync(dir, { recursive: true });
		await page.screenshot({ path: join(dir, `${label}.png`) });
		const text = await page.locator("body").innerText();
		writeFileSync(
			join(dir, `${label}.txt`),
			`${page.url()}\n\n${text.slice(0, 20_000)}`,
		);
	} catch {
		// Evidence is best effort; the outcome is already recorded.
	}
}

/** Runs every path once. Never throws: a broken run is a fault in the result. */
export async function runJourneys(
	options: JourneyOptions,
): Promise<JourneyResult> {
	const log = options.log ?? (() => {});
	const replyTimeout = options.replyTimeoutMs ?? 150_000;
	const outcomes = new Map<PathId, PathOutcome["status"]>();
	const results: PathOutcome[] = [];
	let turns = 0;
	let build: string | null = null;
	try {
		const version = await fetch(new URL("/api/version", options.base), {
			signal: AbortSignal.timeout(15_000),
		});
		build = ((await version.json()) as { build?: string }).build ?? null;
	} catch {
		build = null;
	}

	const minted = await mint(options);
	if ("fault" in minted && minted.fault) {
		const site = minted.fault.kind === "site";
		return {
			paths: site
				? [{ id: "sign-in", status: "fail", detail: minted.fault.detail }]
				: [],
			fault: minted.fault,
			turns,
			build,
		};
	}
	const session = (
		minted as { session: { cookie: { name: string; value: string } } }
	).session;

	let browser: Browser | null = null;
	let context: BrowserContext | null = null;
	let page: Page | null = null;
	try {
		const { chromium } = await import("playwright-core");
		try {
			browser = await chromium.launch({
				executablePath: process.env.CHROME_PATH || undefined,
				channel: process.env.CHROME_PATH ? undefined : "chrome",
				headless: true,
			});
		} catch (error) {
			return {
				paths: [],
				fault: {
					kind: "check",
					detail: `Chrome did not start (${error instanceof Error ? error.message.split("\n")[0] : "error"})`,
				},
				turns,
				build,
			};
		}
		const base = new URL(options.base);
		context = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		await context.addCookies([
			{
				name: session.cookie.name,
				value: session.cookie.value,
				domain: base.hostname,
				path: "/",
				httpOnly: true,
				secure: base.protocol === "https:",
				sameSite: "Lax",
			},
		]);
		// No cookie banner: the replay choice is already made (declined), as a returning visitor's.
		await context.addInitScript(() => {
			try {
				localStorage.setItem("ytimesy.replay-consent", "declined");
			} catch {}
		});
		const activePage = await context.newPage();
		page = activePage;
		const pageErrors: string[] = [];
		activePage.on("pageerror", (error) =>
			pageErrors.push(error.message.slice(0, 200)),
		);
		const word = words();
		const warnings: string[] = [];
		let chatId = "";
		let firstModel = "";
		let secondModel = "";

		const steps: Record<PathId, () => Promise<void>> = {
			"sign-in": async () => {
				const response = await activePage.goto(options.base, {
					waitUntil: "domcontentloaded",
					timeout: 45_000,
				});
				if (!response || response.status() >= 500)
					fail(`the home page answered ${response?.status() ?? "nothing"}`);
				await activePage
					.locator(".left-sidebar-toggle, #project-sidebar")
					.first()
					.waitFor({ state: "attached", timeout: 30_000 })
					.catch(() =>
						fail(
							`the app did not load signed in (at ${new URL(activePage.url()).pathname})`,
						),
					);
				// Signed in and interactive: the account's composer is there.
				await activePage
					.locator(COMPOSER)
					.first()
					.waitFor({ state: "visible", timeout: 30_000 })
					.catch(() => fail("the app loaded without a composer"));
				await activePage.waitForTimeout(1500);
				await dismissBanner(activePage);
			},
			"thread-list": async () => {
				await openSidebar(activePage);
				await activePage
					.locator("li.sidebar-chat-row[data-chat-id], .sidebar-y2-row")
					.first()
					.waitFor({ state: "visible", timeout: 30_000 })
					.catch(() => fail("the sidebar listed no threads"));
			},
			"open-cloud-chat": async () => {
				await openSidebar(activePage);
				// New chat opens a fresh draft, or the empty draft a person left open before.
				await activePage.locator(".sidebar-section-add").first().click();
				await activePage
					.waitForURL((url) => url.pathname.includes("/thread/"), {
						timeout: 20_000,
					})
					.catch(() => fail("New chat did not open a chat"));
				await activePage
					.locator(COMPOSER)
					.first()
					.waitFor({ state: "visible", timeout: 20_000 })
					.catch(() => fail("the new chat has no composer"));
				await activePage.waitForTimeout(1500);
				chatId = await chatIdOf(activePage);
				if (!chatId) fail("the new chat has no id in its address");
				if (await activePage.locator(".session-title[data-role=y2]").count())
					fail("New chat opened the Super agent");
				if (await activePage.locator("[data-role=user]").count())
					fail("New chat opened a chat that already has messages");
				if (await activePage.locator("[data-kind=where-it-runs]").count()) {
					const place =
						(await activePage
							.locator("[data-kind=where-it-runs] button")
							.first()
							.textContent()) ?? "";
					if (/this computer/i.test(place))
						fail(`the new chat runs on ${place.trim()}, not in the cloud`);
				}
			},
			"send-reply": async () => {
				firstModel = await pickModel(activePage, FIRST_MODELS);
				log(`  model: ${firstModel}`);
				turns++;
				await send(
					activePage,
					`Reply with exactly the word ${word.first} and nothing else.`,
				);
				await waitForReply(activePage, word.first, replyTimeout);
			},
			"switch-model": async () => {
				secondModel = await pickModel(activePage, SECOND_MODELS, firstModel);
				log(`  model: ${secondModel}`);
				turns++;
				await send(
					activePage,
					`Reply with exactly the word ${word.second} and nothing else.`,
				);
				await waitForReply(activePage, word.second, replyTimeout);
				if (await activePage.locator("[data-kind=modelSwitch]").count())
					fail(
						`the turn moved to another model: ${(await activePage.locator("[data-kind=modelSwitch]").last().innerText()).slice(0, 200)}`,
					);
				const listed = await listedModel(activePage, chatId);
				if (!listed || modelKey(listed) !== modelKey(secondModel))
					fail(`the chat lists model ${listed ?? "none"}, not ${secondModel}`);
				const shown = (
					(await activePage
						.locator("#session-harness-select")
						.first()
						.textContent()) ?? ""
				).trim();
				if (modelKey(shown) !== modelKey(secondModel))
					fail(`the composer shows ${shown}, not ${secondModel}`);
			},
			"stop-turn": async () => {
				if (!activePage.url().includes(chatId))
					await activePage.goto(
						new URL(`/thread/${chatId}`, options.base).toString(),
					);
				turns++;
				await send(
					activePage,
					`Run the shell command \`sleep 90\` and wait for it to finish, then reply with the word ${word.stopped}.`,
				);
				const stop = activePage.locator("button[aria-label='Stop']").first();
				await stop
					.waitFor({ state: "visible", timeout: 60_000 })
					.catch(() => fail("no Stop button while the turn ran"));
				await activePage.waitForTimeout(4000);
				await stop.click();
				await activePage
					.locator("button[aria-label='Stop']")
					.first()
					.waitFor({ state: "detached", timeout: 45_000 })
					.catch(() => fail("the turn kept running 45 s after Stop"));
				await activePage
					.locator("[data-kind=stopped]")
					.first()
					.waitFor({ state: "visible", timeout: 15_000 })
					.catch(async () => {
						const error = await activePage
							.locator("[data-kind=error]")
							.last()
							.innerText()
							.catch(() => "");
						fail(
							error
								? `Stop ended the turn with an error: ${error.slice(0, 200)}`
								: "no stopped notice after Stop",
						);
					});
				if (
					(
						await activePage.locator("[data-role=assistant]").allInnerTexts()
					).some((reply) => replyHolds(reply, word.stopped))
				)
					fail("the turn finished instead of stopping");
			},
			"super-agent": async () => {
				await openSidebar(activePage);
				const row = activePage.locator(".sidebar-y2-row").first();
				await row
					.waitFor({ state: "visible", timeout: 20_000 })
					.catch(() => fail("no Super agent in the sidebar"));
				const agentChat = await row.getAttribute("data-chat-id");
				if (!agentChat) fail("the Super agent row names no chat");
				await row.locator("button.sidebar-chat").first().click();
				await activePage
					.waitForURL((url) => url.pathname.endsWith(`/thread/${agentChat}`), {
						timeout: 20_000,
					})
					.catch(() => fail("the Super agent did not open"));
				await activePage
					.locator(COMPOSER)
					.first()
					.waitFor({ state: "visible", timeout: 20_000 })
					.catch(() => fail("the Super agent has no composer"));
				turns++;
				await send(
					activePage,
					`Reply with exactly the word ${word.superAgent} and nothing else. Do not use any tool.`,
				);
				await waitForReply(activePage, word.superAgent, replyTimeout);
			},
			"reload-keeps-state": async () => {
				await activePage.goto(
					new URL(`/thread/${chatId}`, options.base).toString(),
					{
						waitUntil: "domcontentloaded",
					},
				);
				const before = await transcript(activePage);
				if (!before.length)
					fail("the chat showed no messages before the reload");
				if (!before.some((line) => replyHolds(line, word.first))) {
					const textLength = (await activePage.locator("body").innerText())
						.length;
					warnings.push(
						`Earlier turns were not found after scrolling to the top (${before.length} message(s) collected, page text ${textLength} characters); screenshot kept as earlier-turns.png.`,
					);
					await keepEvidence(activePage, options.artifacts, "earlier-turns");
					try {
						mkdirSync(options.artifacts, { recursive: true });
						writeFileSync(
							join(options.artifacts, "earlier-turns.json"),
							`${JSON.stringify({ url: activePage.url(), textLength, collected: before }, null, 2)}\n`,
						);
					} catch {}
				}
				await activePage.reload({ waitUntil: "domcontentloaded" });
				const after = await transcript(activePage);
				if (!after.length) fail("the chat showed no messages after a reload");
				const lost = before.filter((line) => !after.includes(line));
				if (lost.length)
					fail(
						`after a reload the chat lost: ${lost.join(" / ").slice(0, 240)}`,
					);
				const shown = (
					(await activePage
						.locator("#session-harness-select")
						.first()
						.textContent()) ?? ""
				).trim();
				if (modelKey(shown) !== modelKey(secondModel))
					fail(
						`after a reload the composer shows ${shown}, not ${secondModel}`,
					);
			},
		};

		for (const path of CHECK_PATHS) {
			if (options.skip?.includes(path.id)) {
				results.push({
					id: path.id,
					status: "skipped",
					detail: "not checked on this target",
				});
				outcomes.set(path.id, "pass");
				continue;
			}
			const blocker = blockedBy(path.id, outcomes);
			if (blocker) {
				results.push({
					id: path.id,
					status: "blocked",
					detail: `needs ${blocker}`,
				});
				outcomes.set(path.id, "blocked");
				continue;
			}
			const started = Date.now();
			log(`${path.label} ...`);
			try {
				await steps[path.id]();
				results.push({ id: path.id, status: "pass", ms: Date.now() - started });
				outcomes.set(path.id, "pass");
				log(`  pass (${((Date.now() - started) / 1000).toFixed(1)} s)`);
			} catch (error) {
				const detail =
					error instanceof PathFailure
						? error.message
						: `${error instanceof Error ? error.message.split("\n")[0] : String(error)}`.slice(
								0,
								300,
							);
				results.push({
					id: path.id,
					status: "fail",
					detail,
					ms: Date.now() - started,
				});
				outcomes.set(path.id, "fail");
				log(`  FAIL: ${detail}`);
				await keepEvidence(activePage, options.artifacts, path.id);
			}
		}
		if (pageErrors.length)
			log(`Page errors seen: ${pageErrors.slice(0, 5).join(" | ")}`);
		for (const w of warnings) log(`Warning: ${w}`);
		return { paths: results, turns, build, warnings };
	} catch (error) {
		await keepEvidence(page, options.artifacts, "unexpected");
		return {
			paths: results,
			fault: {
				kind: "check",
				detail: `the check crashed: ${error instanceof Error ? error.message.split("\n")[0] : String(error)}`,
			},
			turns,
			build,
		};
	} finally {
		await context?.close().catch(() => {});
		await browser?.close().catch(() => {});
	}
}
