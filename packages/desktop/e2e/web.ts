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
import { type Browser, chromium, type Page } from "playwright-core";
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
 * The person's messages of the open chat, read the way a person finds them
 * (shared by the app's page and the browser's): what shows, then scrolled to
 * the top again and again until no new message appears, collected across
 * scroll positions (rows mount as they near the view).
 */
export const TRANSCRIPT_USER_MESSAGES = `(async () => {
	const seen = new Set();
	const collect = () => {
		for (const row of document.querySelectorAll('[data-role=user]'))
			seen.add(row.innerText.trim().slice(0, 200));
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
	readonly pageErrors: string[] = [];
	/** Every toast the page showed since it opened (across reloads), as "type: text". */
	readonly toasts: string[] = [];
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
		const page = await browserContext.newPage();
		const web = new WebPage(context, browser, page);
		page.on("pageerror", (error) =>
			web.pageErrors.push(String(error).slice(0, 300)),
		);
		await page.exposeFunction("__e2eToast", (text: string) => {
			web.toasts.push(text);
		});
		await page.addInitScript(() => {
			const seen = new WeakSet<Element>();
			new MutationObserver(() => {
				for (const toast of document.querySelectorAll("[data-sonner-toast]")) {
					if (seen.has(toast)) continue;
					seen.add(toast);
					const type = toast.getAttribute("data-type") ?? "default";
					(window as unknown as { __e2eToast(text: string): void }).__e2eToast(
						`${type}: ${(toast.textContent ?? "").trim().slice(0, 200)}`,
					);
				}
			}).observe(document, { childList: true, subtree: true });
		});
		await page.goto(context.origin, { waitUntil: "domcontentloaded" });
		await web.settle();
		return web;
	}

	/** The cookie banner away and the left sidebar open, as a person leaves them. */
	async settle() {
		await this.page
			.getByRole("button", { name: "Reject all" })
			.click({ timeout: 4000 })
			.catch(() => undefined);
		await this.openSidebar();
	}

	async openSidebar() {
		await this.page
			.evaluate(() => {
				if (document.documentElement.dataset.sidebar !== "open")
					(
						document.querySelector(".left-sidebar-toggle") as HTMLElement | null
					)?.click();
			})
			.catch(() => undefined);
	}

	async reload() {
		await this.page.reload({ waitUntil: "domcontentloaded" });
		await this.settle();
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

	/** Opens a chat from its sidebar row, as a person clicks it. */
	async openThread(chatId: string) {
		await this.openSidebar();
		await this.page
			.locator(
				`li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat`,
			)
			.first()
			.click({ timeout: 30_000 });
		await this.page.waitForURL((url) => url.pathname.endsWith(chatId), {
			timeout: 20_000,
		});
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
	}

	/** Opens a project's Super agent from its sidebar row. */
	async openSuperAgent(projectId: string) {
		await this.openSidebar();
		await this.page
			.locator(
				`.sidebar-y2-row[data-project-id="${projectId}"] button.sidebar-chat`,
			)
			.first()
			.click({ timeout: 60_000 });
		await this.page.waitForURL((url) => url.pathname.includes("/thread/"), {
			timeout: 20_000,
		});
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
		await row.waitFor({ timeout: 60_000 });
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
		await composer.fill(text);
		await composer.press("Enter");
	}

	path() {
		return new URL(this.page.url()).pathname;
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
			`${this.path()}\n\n${text}\n\n--- page errors\n${this.pageErrors.join("\n")}\n`,
		);
	}

	async close() {
		await this.browser.close().catch(() => undefined);
	}
}
