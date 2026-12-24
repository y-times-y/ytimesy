/**
 * The web app in a browser, signed in as the same person as the journey's
 * desktop app: what a person sees of their computer from another device
 * (docs/design/local-only-chats.md, phases 3 and 4). A headless Chrome page
 * (the system's Chrome, or E2E_CHROME) against the same local stack; the page
 * is driven the way a person uses it: the sidebar, the composer, the model
 * picker.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import {
	type Browser,
	chromium,
	type Locator,
	type Page,
} from "playwright-core";
import type { E2eContext } from "./harness";

const CHROME =
	process.env.E2E_CHROME ??
	(process.platform === "darwin"
		? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
		: "/usr/bin/google-chrome");

const COMPOSER = `textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea`;

/** One thread row of the sidebar as a person sees it. */
export type SidebarRow = {
	readonly chatId: string;
	readonly group: string | null;
	readonly title: string;
	/** The project the row names (its project dot's label). */
	readonly project: string;
	/** The small marks on the row's second line (model, computer, cloud). */
	readonly marks: readonly string[];
};

/** The script that reads a thread row (shared by the app's page and the browser's). */
export const SIDEBAR_ROW = (chatId: string) => `(() => {
	const row = document.querySelector('li.sidebar-chat-row[data-variant=thread][data-chat-id="${chatId}"]');
	if (!row) return null;
	return {
		chatId: ${JSON.stringify(chatId)},
		group: row.closest('.sidebar-thread-group[data-group-name]')?.getAttribute('data-group-name') ?? null,
		title: row.querySelector('.sidebar-chat-title')?.textContent.trim() ?? '',
		project: row.querySelector('.sidebar-chat-meta-project > span:not(.sidebar-project-dot):not(.thread-id)')?.textContent.trim() ?? '',
		marks: [...row.querySelectorAll('.sidebar-chat-meta-icon')].map(e => e.getAttribute('data-meta')),
	};
})()`;

/**
 * Where an open chat runs, as a person sees it twice: the sidebar row's place
 * mark ("computer" or "machine", the cloud) and the place toggle above the
 * composer (its first option is the computer). Null where the page shows none.
 */
export const PLACE_STATE = (chatId: string) => `(() => {
	const row = document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"]');
	const mark = row?.querySelector('.sidebar-chat-meta-icon[data-meta=computer], .sidebar-chat-meta-icon[data-meta=machine]')?.getAttribute('data-meta') ?? null;
	const radios = [...document.querySelectorAll('[data-kind=chat-place] [role=radio]')];
	const at = radios.findIndex((radio) => radio.getAttribute('aria-checked') === 'true');
	return { mark, toggle: at < 0 ? null : at === 0 ? 'computer' : 'machine' };
})()`;
export type PlaceState = {
	readonly mark: string | null;
	readonly toggle: string | null;
};
export const placeAgrees = (place: PlaceState | null | undefined) =>
	!place?.mark || !place.toggle || place.mark === place.toggle;

/** A place mismatch, logged and kept: every journey fails on one (checkInvariants, problems()). */
export function notePlaceMismatch(
	where: string,
	chatId: string,
	place: PlaceState,
) {
	const line = `${where}: chat ${chatId} row mark ${place.mark} but place toggle ${place.toggle}`;
	console.error(`[e2e] place mismatch: ${line}`);
	return line;
}

/** Records every toast's text and type into `window.__e2eToasts` (runs before the page's own scripts; once per page). */
export const TOAST_RECORDER = `(() => {
	if (window.__e2eToasts) return;
	const seen = (window.__e2eToasts = []);
	const known = new WeakSet();
	const record = () => {
		for (const toast of document.querySelectorAll('[data-sonner-toast]')) {
			if (known.has(toast)) continue;
			const text = (toast.textContent || '').trim();
			if (!text) continue;
			known.add(toast);
			seen.push({ type: toast.getAttribute('data-type') || '', text: text.slice(0, 200), at: Date.now() });
		}
	};
	new MutationObserver(record).observe(document, { childList: true, subtree: true, characterData: true });
})()`;

/**
 * Times a send on the page (the app's or the browser's): installed just before
 * Enter, it notes when the composer's Enter went down, when the person's
 * message was first in the transcript and when it was first seen there (in
 * view and painted: a list kept unpainted while it settles holds it unseen),
 * and when the working line was first seen, as the page changes or scrolls
 * (so no frame is missed), and the most copies of the message seen at once.
 */
export const SEND_TIMER = (text: string) => `(() => {
	window.__e2eSendTimer?.stop();
	const text = ${JSON.stringify(text)};
	const t = { enterAt: 0, inPageAt: 0, bubbleAt: 0, workingAt: 0, bubbles: 0, maxBubbles: 0, idleLateMs: 0, inPage: [] };
	// How busy the machine is, read before Enter while nothing of the app runs:
	// the most a 10 ms timer came late. A slow shared runner shows here; the
	// app's own work after Enter does not.
	let last = performance.now();
	const probe = setInterval(() => {
		const at = performance.now();
		if (!t.enterAt) t.idleLateMs = Math.max(t.idleLateMs, at - last - 10);
		last = at;
	}, 10);
	// Seen: painted (not visibility: hidden), inside the window and inside the
	// transcript's scrolled view (a row below the fold is in the page but not seen).
	const seen = (e) => {
		if (getComputedStyle(e).visibility === 'hidden') return false;
		const r = e.getBoundingClientRect();
		if (!r.height || r.bottom <= 0 || r.top >= innerHeight) return false;
		const list = e.closest('.session-timeline');
		if (!list) return true;
		const v = list.getBoundingClientRect();
		return r.bottom > v.top && r.top < v.bottom;
	};
	t.look = () => {
		const now = performance.now();
		const copies = [...document.querySelectorAll('[data-role=user]')].filter((e) => (e.textContent || '').includes(text));
		const bubbles = copies.filter(seen).length;
		t.bubbles = bubbles;
		t.maxBubbles = Math.max(t.maxBubbles, bubbles);
		if (!t.enterAt) return;
		if (copies.length && !t.inPageAt) t.inPageAt = now;
		const on = copies.length > 0;
		if (on !== (t.inPage.at(-1)?.on ?? false)) t.inPage.push({ on, ms: Math.round(now - t.enterAt) });
		if (bubbles && !t.bubbleAt) t.bubbleAt = now;
		if (!t.workingAt && [...document.querySelectorAll('.session-working')].some(seen)) t.workingAt = now;
	};
	const onKey = (e) => {
		if (e.key === 'Enter' && !e.shiftKey && !t.enterAt && e.target && e.target.tagName === 'TEXTAREA') t.enterAt = performance.now();
	};
	document.addEventListener('keydown', onKey, true);
	// A list shown once it settled changes only its style.
	const observer = new MutationObserver(() => t.look());
	observer.observe(document.body, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ['style'] });
	// A scroll moves rows into view without changing the page.
	const onScroll = () => t.look();
	document.addEventListener('scroll', onScroll, true);
	// The same read of the machine, from a worker's own thread, kept running
	// after Enter: a worker is not held by the page's work, so a tick of its 5 ms
	// timer that came late while the message was awaited was the machine not
	// running us (a shared runner stalled), not the app. A page held by its
	// own render, or waiting on a round trip, leaves the worker on time.
	const ticks = [];
	let worker = null;
	try {
		const url = URL.createObjectURL(new Blob([
			'let last = performance.timeOrigin + performance.now();' +
			'setInterval(() => { const at = performance.timeOrigin + performance.now(); postMessage([at, at - last - 5]); last = at; }, 5);',
		], { type: 'text/javascript' }));
		worker = new Worker(url);
		worker.onmessage = (e) => ticks.push(e.data);
		URL.revokeObjectURL(url);
	} catch {}
	// The most the worker's timer came late between Enter and the message seen.
	t.stallMs = () => {
		if (!t.enterAt) return 0;
		const from = performance.timeOrigin + t.enterAt;
		const to = performance.timeOrigin + (t.bubbleAt || performance.now());
		let most = 0;
		for (const [at, late] of ticks) if (at >= from && at - late - 5 <= to) most = Math.max(most, late);
		return most;
	};
	t.stop = () => { clearInterval(probe); if (worker) worker.terminate(); observer.disconnect(); document.removeEventListener('keydown', onKey, true); document.removeEventListener('scroll', onScroll, true); };
	window.__e2eSendTimer = t;
})()`;

/**
 * What SEND_TIMER saw: milliseconds from Enter to the message seen and to the
 * working line seen (null: not yet), how long the message was in the
 * transcript before it was seen, and the copies seen now and at most.
 */
export type SendTiming = {
	readonly bubbleMs: number | null;
	readonly workingMs: number | null;
	readonly unseenMs: number | null;
	readonly bubbles: number;
	readonly maxBubbles: number;
	/** Each time the message came into the transcript or left it, in ms after Enter. Read as the page changes, not frame by frame: a Linux runner's window draws about one frame a second. */
	readonly inPage: readonly { readonly on: boolean; readonly ms: number }[];
	/** The most a 10 ms timer came late before Enter: how busy the machine was. */
	readonly idleLateMs: number;
	/** The most a worker's 5 ms timer came late between Enter and the message seen: the machine not running us, not the page's work. */
	readonly stallMs: number;
};
export const READ_SEND_TIMER = `(() => {
	const t = window.__e2eSendTimer;
	if (!t) return null;
	t.look();
	return {
		bubbleMs: t.enterAt && t.bubbleAt ? Math.round(t.bubbleAt - t.enterAt) : null,
		workingMs: t.enterAt && t.workingAt ? Math.round(t.workingAt - t.enterAt) : null,
		unseenMs: t.inPageAt && t.bubbleAt ? Math.round(t.bubbleAt - t.inPageAt) : null,
		bubbles: t.bubbles,
		maxBubbles: t.maxBubbles,
		inPage: t.inPage,
		idleLateMs: Math.round(t.idleLateMs),
		stallMs: Math.round(t.stallMs()),
	};
})()`;

/** A toast that says something went wrong (sonner's error type, or the words of the page's plain error toasts). */
export const PROBLEM_TOAST =
	/couldn'?t|could not|can'?t|cannot|failed|not sent|went wrong|error|try again|refused|not available|is off/i;

export type PageProblems = {
	readonly toasts: readonly string[];
	readonly pageErrors: readonly string[];
	/** Chats whose composer showed another model on a later open (nobody changed it). */
	readonly models: readonly string[];
	/** Chats whose row mark and place toggle said different places at an open. */
	readonly places: readonly string[];
};

/** The picker's label before the chat's model is read: no model yet, never one the chat had. */
const NO_MODEL_YET = "Select model";

/** A chat's composer model, once it shows the same text twice in a row ("" for none, or after `ms`). */
export async function settledModel(read: () => Promise<string>, ms = 10_000) {
	const end = Date.now() + ms;
	let last = "";
	while (Date.now() < end) {
		const now = (await read().catch(() => "")).trim();
		// "Select model" held steady: the chat names no model (yet), so nothing to compare.
		if (now && now === last) return now === NO_MODEL_YET ? "" : now;
		last = now;
		await delay(400);
	}
	return "";
}

/** The chats whose composer model was not the same on every open. */
export function modelDrift(models: ReadonlyMap<string, readonly string[]>) {
	return [...models]
		.filter(([, seen]) => new Set(seen).size > 1)
		.map(([chatId, seen]) => `${chatId}: ${seen.join(" -> ")}`);
}

/**
 * The person's messages of the open chat, read the way a person finds them
 * (shared by the app's page and the browser's): what shows, then scrolled to
 * the top again and again until no new message appears, collected across
 * scroll positions (rows mount as they near the view).
 */
export const TRANSCRIPT_USER_MESSAGES = `(async () => {
	const seen = new Set();
	const collect = () => {
		for (const row of document.querySelectorAll('[data-role=user]'))
			seen.add((row.innerText || row.textContent || "").trim().slice(0, 200));
	};
	const pause = (ms) => new Promise((r) => setTimeout(r, ms));
	collect();
	let quiet = 0;
	for (let round = 0; round < 40 && quiet < 3; round++) {
		const before = seen.size;
		const list = document.querySelector('.session-timeline');
		if (list) list.scrollTop = 0;
		await pause(700);
		collect();
		quiet = seen.size === before ? quiet + 1 : 0;
	}
	const list = document.querySelector('.session-timeline');
	if (list) list.scrollTop = list.scrollHeight;
	return [...seen];
})()`;

export class WebPage {
	/** Uncaught page errors after the page loaded. */
	readonly pageErrors: string[] = [];
	/**
	 * Uncaught errors while the page loads (set aside: React's hydration error
	 * #418 is thrown during load on main today); logged, never failed on.
	 */
	readonly loadErrors: string[] = [];
	private loading = true;
	/** Each chat's composer model at every open (the invariant: one model per chat). */
	readonly models = new Map<string, string[]>();
	readonly placeMismatches: string[] = [];
	/** Toasts of the pages before the last reload. */
	private readonly earlierToasts: { type: string; text: string }[] = [];
	private constructor(
		readonly context: E2eContext,
		private readonly browser: Browser,
		readonly page: Page,
	) {}

	/** A signed-in browser tab on the web app, the left sidebar open. */
	static async open(context: E2eContext) {
		if (!existsSync(CHROME))
			throw new Error(`No Chrome at ${CHROME}: set E2E_CHROME`);
		const browser = await chromium.launch({
			executablePath: CHROME,
			headless: true,
		});
		const browserContext = await browser.newContext({
			viewport: { width: 1440, height: 900 },
		});
		await browserContext.addCookies([
			{
				name: "better-auth.session_token",
				value: context.cookie,
				url: context.origin,
				httpOnly: true,
			},
		]);
		// Every toast the page ever shows, kept after it fades (a toast lasts a
		// few seconds; a journey's last look would miss one shown on the way).
		await browserContext.addInitScript(TOAST_RECORDER);
		const page = await browserContext.newPage();
		const web = new WebPage(context, browser, page);
		page.on("pageerror", (error) => {
			console.log(`[diag-page-error] web loading=${web.loading} ${page.url()} ${String(error).slice(0, 12000)}`);
			(web.loading ? web.loadErrors : web.pageErrors).push(
				String(error).slice(0, 300),
			);
		});
		page.on("console", (message) => {
			if (message.type() === "error" || message.text().startsWith("[")) console.log(`[diag-console] ${message.text().slice(0, 1500)}`);
		});
		page.on("requestfailed", (request) => console.log(`[diag-net] failed ${request.url().slice(0, 200)} ${request.failure()?.errorText}`));
		page.on("response", (response) => {
			const url = response.url();
			if (response.status() >= 400 || (response.request().postData() ?? "").includes("changelog"))
				console.log(`[diag-net] ${Date.now()} ${response.status()} ${url.slice(0, 200)} ${(response.request().postData() ?? "").slice(0, 300)}`);
		});
		await page.goto(context.origin, { waitUntil: "domcontentloaded" });
		await web.settle();
		web.loaded();
		return web;
	}

	private loaded() {
		this.loading = false;
		if (this.loadErrors.length)
			console.log(
				`[e2e] web: ${this.loadErrors.length} error(s) during page load set aside (hydration #418 is known on main): ${this.loadErrors.at(-1)}`,
			);
	}

	/** The cookie banner away and the left sidebar open, as a person leaves them. */
	async settle() {
		await this.page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 4000 })
			.catch(() => undefined);
		await this.openSidebar();
	}

	/**
	 * Clicks the toggle until the sidebar is open: on a slow machine the first
	 * click can come before the page listens, and a person clicks again.
	 */
	async openSidebar() {
		const { ok } = await this.until(
			() =>
				this.page.evaluate(async () => {
					const open = () =>
						document.documentElement.dataset.sidebar === "open";
					if (open()) return true;
					(
						document.querySelector(".left-sidebar-toggle") as HTMLElement | null
					)?.click();
					await new Promise((done) => setTimeout(done, 200));
					return open();
				}),
			(open) => open,
			15_000,
		);
		if (!ok) throw new Error("The web page's sidebar never opened");
	}

	async reload() {
		// The recorder starts again with the new page: keep what it saw so far.
		this.earlierToasts.push(...(await this.toasts()));
		this.loading = true;
		await this.page.reload({ waitUntil: "domcontentloaded" });
		await this.settle();
		this.loaded();
	}

	/** Waits until `read` answers something `ok` takes; the last answer either way. */
	async until<T>(
		read: () => Promise<T>,
		ok: (value: T) => boolean,
		ms = 30_000,
	) {
		const end = Date.now() + ms;
		const passes = (value: T) => {
			try {
				return ok(value);
			} catch {
				return false;
			}
		};
		let last = await read().catch(() => undefined as T);
		while (!passes(last) && Date.now() < end) {
			await delay(300);
			last = await read().catch(() => undefined as T);
		}
		return { ok: passes(last), last };
	}

	/** The thread row of a chat, once the sidebar lists it (null after `ms`). */
	async row(chatId: string, ms = 60_000) {
		const found = await this.until(
			() =>
				this.page.evaluate(SIDEBAR_ROW(chatId)) as Promise<SidebarRow | null>,
			(row) => Boolean(row),
			ms,
		);
		return found.last ?? null;
	}

	/** Unfolds the Threads list's Settled group, as a person does to see older chats. */
	async openSettled() {
		await this.openSidebar();
		await this.page
			.locator(
				".sidebar-settled > .sidebar-settled-toggle[aria-expanded=false]",
			)
			.first()
			.click({ timeout: 3000 })
			.catch(() => undefined);
		await delay(500);
	}

	/** The ids of every thread row the sidebar shows now. */
	threadIds() {
		return this.page.evaluate(() =>
			[
				...document.querySelectorAll(
					"li.sidebar-chat-row[data-variant=thread][data-chat-id]",
				),
			].map((row) => row.getAttribute("data-chat-id") as string),
		);
	}

	/** The Super agent rows: their project and chat ids and text. */
	superAgentRows() {
		return this.page.evaluate(() =>
			[...document.querySelectorAll(".sidebar-y2-row")].map((row) => ({
				chatId: row.getAttribute("data-chat-id"),
				projectId: row.getAttribute("data-project-id"),
				text: (row.textContent ?? "").trim().slice(0, 120),
				pending: row.getAttribute("data-pending") === "true",
			})),
		);
	}

	/**
	 * Waits for a sidebar row. Past the five newest finished chats it waits
	 * under "Settled", which a person opens (as `Desktop.openThread` does).
	 */
	private async rowShows(row: Locator, timeoutMs: number) {
		const end = Date.now() + timeoutMs;
		const shows = (timeout: number) =>
			row
				.waitFor({ timeout: Math.max(timeout, 1) })
				.then(() => true)
				.catch(() => false);
		while (Date.now() < end) {
			if (await shows(Math.min(2000, end - Date.now()))) return true;
			await this.page
				.locator(
					".sidebar-settled > .sidebar-settled-toggle[aria-expanded=false]",
				)
				.click({ timeout: 500 })
				.catch(() => undefined);
		}
		return shows(1);
	}

	/** Opens a chat from its sidebar row, as a person clicks it. */
	async openThread(chatId: string) {
		await this.openSidebar();
		const row = this.page
			.locator(
				`li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat`,
			)
			.first();
		// A page opened while the computer showed offline lists none of its chats
		// until its next read of the computers (30 s): a person reloads. Wait on
		// the row itself, reloading each 10 s, for the 60 s the other opens give.
		const end = Date.now() + 60_000;
		for (;;) {
			const left = end - Date.now();
			const found = await this.rowShows(
				row,
				Math.min(10_000, Math.max(left, 1)),
			);
			if (found) break;
			if (left <= 10_000)
				throw new Error(
					`the web sidebar never listed the chat ${chatId} (it shows: ${(await this.threadIds().catch(() => [])).join(", ") || "no threads"})`,
				);
			await this.reload();
			await this.openSidebar();
		}
		await row.click({ timeout: 10_000 });
		await this.page.waitForURL((url) => url.pathname.endsWith(chatId), {
			timeout: 20_000,
		});
		await this.noteChat(chatId);
	}

	/** What the shared invariants need of an opened chat: its composer model and where it runs, both ways. */
	private async noteChat(chatId: string) {
		const model = await settledModel(() => this.composerModel());
		if (model)
			this.models.set(chatId, [...(this.models.get(chatId) ?? []), model]);
		const place = await this.placeOf(chatId);
		if (!placeAgrees(place.last))
			this.placeMismatches.push(
				notePlaceMismatch("web", chatId, place.last as PlaceState),
			);
	}

	/** The row's place mark and the place toggle of the open chat, once they agree (about 5 s). */
	placeOf(chatId: string, ms = 5000) {
		return this.until(
			() => this.page.evaluate(PLACE_STATE(chatId)) as Promise<PlaceState>,
			placeAgrees,
			ms,
		);
	}

	/**
	 * Opens a chat of the computer as a person finds it: its thread row, or its
	 * line under the computer in the Computers section (by its title).
	 */
	async openComputerChat(chatId: string, title: string) {
		await this.openSidebar();
		const thread = this.page.locator(
			`li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat`,
		);
		const computerLine = this.page
			.locator(".sidebar-computers button.sidebar-chat")
			.filter({ hasText: title });
		await thread.or(computerLine).first().waitFor({ timeout: 60_000 });
		if (await thread.count()) await thread.first().click();
		else await computerLine.first().click();
		await this.page.waitForURL((url) => url.pathname.endsWith(chatId), {
			timeout: 20_000,
		});
		await this.noteChat(chatId);
	}

	/** Opens a project's Super agent from its sidebar row. */
	async openSuperAgent(projectId: string) {
		await this.openSidebar();
		const before = this.path();
		await this.page
			.locator(
				`.sidebar-y2-row[data-project-id="${projectId}"] button.sidebar-chat`,
			)
			.first()
			.click({ timeout: 60_000 });
		// Another chat, not the one open before (a thread open before has '/thread/' too).
		await this.page.waitForURL(
			(url) => url.pathname.includes("/thread/") && url.pathname !== before,
			{ timeout: 20_000 },
		);
		await delay(1000);
		return new URL(this.page.url()).pathname;
	}

	/** "+" in Threads: a new chat in the open project (the one a row opened last). */
	async newChat() {
		await this.openSidebar();
		const before = this.path();
		await this.page.locator(".sidebar-section-add").first().click();
		await this.until(
			async () => this.path(),
			(path) => path !== before,
			20_000,
		);
		await this.page.locator(COMPOSER).first().waitFor({ timeout: 30_000 });
		await delay(1000);
	}

	/** Where the new chat runs, as the composer shows it, and its folder. */
	async composerPlace() {
		return this.page.evaluate(() => ({
			where: (
				document.querySelector("[data-kind=where-it-runs]")?.textContent ?? ""
			).trim(),
			folder: (
				document.querySelector("[data-kind=local-folder]")?.textContent ?? ""
			).trim(),
		}));
	}

	/** The models the picker offers for the app's key (a key's section, as the app's own picker lists them). */
	async modelChoices() {
		await this.openModelPicker();
		const labels = await this.page.evaluate(() =>
			[
				...document.querySelectorAll(
					'[data-local-source="anthropic"] [data-model-option]',
				),
			].map((e) => ((e as HTMLElement).title.split(" · ")[0] ?? "").trim()),
		);
		await this.page.keyboard.press("Escape");
		await delay(300);
		return labels;
	}

	/** Picks the n-th model of the app's key in the composer's picker; returns its label. */
	async pickModel(index: number) {
		await this.openModelPicker();
		const option = this.page
			.locator('[data-local-source="anthropic"] [data-model-option]')
			.nth(index);
		const label = ((await option.getAttribute("title")) ?? "")
			.split(" · ")[0]
			?.trim();
		await option.click();
		// The person changed this chat's model: its earlier opens no longer count.
		const open = this.path().split("/thread/")[1];
		if (open) this.models.delete(open);
		await delay(300);
		await this.page.keyboard.press("Escape").catch(() => undefined);
		await delay(300);
		return label ?? "";
	}

	/** The model the composer shows for the open chat. */
	async composerModel() {
		return (
			(await this.page
				.locator("#session-harness-select")
				.first()
				.textContent({ timeout: 15_000 })
				.catch(() => "")) ?? ""
		).trim();
	}

	private async openModelPicker() {
		await this.page.locator("#session-harness-select").first().click();
		await this.page
			.locator('[data-local-source="anthropic"] [data-model-option]')
			.first()
			.waitFor({ timeout: 15_000 });
	}

	/**
	 * Watches the page's main thread from now on (long tasks, across reloads by
	 * a ping from outside): the returned call says the longest time the page
	 * did not answer, and the total.
	 */
	async watchMainThread() {
		let longestMs = 0;
		let totalMs = 0;
		let running = true;
		const loop = (async () => {
			while (running) {
				const asked = Date.now();
				await Promise.race([
					this.page.evaluate(() => 1).catch(() => undefined),
					delay(60_000),
				]);
				const took = Date.now() - asked;
				// A navigation answers nothing for a moment: only real stalls count.
				if (took > 200) {
					totalMs += took;
					longestMs = Math.max(longestMs, took);
				}
				await delay(100);
			}
		})();
		return async () => {
			running = false;
			await loop;
			return { longestMs, totalMs };
		};
	}

	/** Whether the page shows this text within `ms`. */
	async shows(text: string, ms = 60_000) {
		return (
			await this.until(
				() => this.page.evaluate(() => document.body.innerText),
				(body) => typeof body === "string" && body.includes(text),
				ms,
			)
		).ok;
	}

	/** The person's messages in the open chat, scrolled up until nothing more loads. */
	async userMessages() {
		return this.page.evaluate(TRANSCRIPT_USER_MESSAGES) as Promise<string[]>;
	}

	/** Opens a thread row by its title (a cloud chat the person already has); its chat id. */
	async openThreadByTitle(title: string) {
		await this.openSidebar();
		const row = this.page
			.locator("li.sidebar-chat-row[data-chat-id]")
			.filter({ hasText: title })
			.first();
		if (!(await this.rowShows(row, 60_000)))
			throw new Error(`the web sidebar never listed "${title}"`);
		const chatId = (await row.getAttribute("data-chat-id")) ?? "";
		await row.locator("button.sidebar-chat").first().click();
		await this.page.waitForURL((url) => url.pathname.endsWith(chatId), {
			timeout: 20_000,
		});
		return chatId;
	}

	/** Types a message into the composer and presses Enter. */
	async send(text: string) {
		const composer = this.page.locator(COMPOSER).first();
		await composer.waitFor({ timeout: 30_000 });
		await composer.click();
		await this.page.evaluate(() => {
			const w = window as any;
			w.__diag = [];
			const box = () => document.querySelector('[data-control="composer-input"]') as HTMLTextAreaElement | null;
			const note = (what: string) => w.__diag.push([Math.round(performance.now()), what, box()?.value, box()?.getAttribute("aria-busy"), box()?.isConnected]);
			for (const type of ["input", "keydown", "keyup"]) document.addEventListener(type, (e: any) => note(`${type}:${e.key ?? ""}:${e.target?.isConnected}`), true);
			document.addEventListener("keydown", (e) => note(`bubbled prevented=${e.defaultPrevented}`));
			new MutationObserver(() => { const v = `${box()?.value}|${box()?.getAttribute("aria-busy")}`; if (v !== w.__diagLast) { w.__diagLast = v; note("change"); } }).observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
		});
		await composer.fill(text);
		await composer.press("Enter");
		void delay(20_000).then(async () => console.log(`[diag-send] ${text} ${JSON.stringify(await this.page.evaluate(() => (window as any).__diag))}`)).catch(() => undefined);
	}

	/** Types a message and presses Enter with the send timer on (SEND_TIMER); its timings once both showed, or after 5 s. */
	async timedSend(text: string) {
		const composer = this.page.locator(COMPOSER).first();
		await composer.waitFor({ timeout: 30_000 });
		await composer.click();
		await composer.fill(text);
		await this.page.evaluate(SEND_TIMER(text));
		// A moment of idle page for the timer's read of the machine's load.
		await delay(300);
		await composer.press("Enter");
		await this.until(
			() => this.sendTiming(),
			(t) => t?.bubbleMs != null && t.workingMs != null,
			5000,
		);
		return this.sendTiming();
	}
	/** What the send timer saw so far (null before `timedSend`). */
	sendTiming() {
		return this.page.evaluate(READ_SEND_TIMER) as Promise<SendTiming | null>;
	}

	path() {
		return new URL(this.page.url()).pathname;
	}

	/** Every toast shown since the page (or its last reload) opened: type and text. */
	async toasts() {
		const now =
			((await this.page
				.evaluate(() => (window as { __e2eToasts?: unknown }).__e2eToasts)
				.catch(() => [])) as { type: string; text: string }[] | undefined) ??
			[];
		return [...this.earlierToasts, ...now];
	}

	/**
	 * What went wrong on the page so far: error toasts (a toast of the error
	 * type or with an error's words) and uncaught page errors. A journey that
	 * expects a refusal reads `toasts()` itself and passes what it expects.
	 */
	async problems(expected: readonly RegExp[] = []): Promise<PageProblems> {
		const toasts = (await this.toasts())
			.filter(
				(toast) => toast.type === "error" || PROBLEM_TOAST.test(toast.text),
			)
			.map((toast) => toast.text)
			.filter((text) => !expected.some((pattern) => pattern.test(text)));
		return {
			toasts,
			pageErrors: [...this.pageErrors],
			models: modelDrift(this.models),
			places: [...this.placeMismatches],
		};
	}

	/** A screenshot of the page (E2E_ARTIFACTS, or the given folder). */
	async shot(label: string, dir = process.env.E2E_ARTIFACTS) {
		if (!dir) return null;
		mkdirSync(dir, { recursive: true });
		const file = join(dir, `${label.replace(/[^\w.-]+/g, "_")}.png`);
		await this.page.screenshot({ path: file }).catch(() => undefined);
		return file;
	}

	async keepEvidence(label: string) {
		const dir = process.env.E2E_ARTIFACTS;
		if (!dir) return;
		await this.shot(`web-${label}`, dir);
		const text = await this.page
			.evaluate(() => document.body.innerText.slice(0, 8000))
			.catch(() => "");
		writeFileSync(
			join(dir, `web-${label.replace(/[^\w.-]+/g, "_")}.txt`),
			`${this.path()}\n\n${text}\n\n--- page errors\n${this.pageErrors.join("\n")}\n--- toasts\n${JSON.stringify(await this.toasts())}\n`,
		);
	}

	async close() {
		await this.browser.close().catch(() => undefined);
	}
}
