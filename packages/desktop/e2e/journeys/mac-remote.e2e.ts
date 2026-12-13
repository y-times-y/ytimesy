import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, type DesktopOptions, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The owner's ask of 2026-12-12: a person's Mac is a real remote machine from
// the web app. The right sidebar of a chat on the computer uses the same
// panels as the app there (Files, Diff, ...), over one typed channel to the
// app; what a browser may do is granted per browser on the computer. The app
// (hidden, paired to the local stack, scripted model) holds the chats; a
// browser tab of the web app, signed in as the same person, drives them.

/** A measurement kept with the run's evidence (the folder may not exist yet). */
function keepMeasure(file: string, line: string) {
	const dir = process.env.E2E_ARTIFACTS;
	if (!dir) return;
	mkdirSync(dir, { recursive: true });
	writeFileSync(join(dir, file), `${line}\n`);
}

/** Runs a journey with the app and a browser tab; both are kept as evidence on a failure, and neither may show an error. */
function withWeb(
	name: string,
	body: (app: Desktop, web: () => Promise<WebPage>) => Promise<void>,
	options: DesktopOptions = {},
) {
	return journey(
		context,
		name,
		async (app) => {
			let web: WebPage | null = null;
			try {
				await body(app, async () => {
					web ??= await WebPage.open(context);
					return web;
				});
				const opened = web as WebPage | null;
				if (opened) await noErrors(opened, app);
			} catch (error) {
				await (web as WebPage | null)?.keepEvidence(name);
				throw error;
			} finally {
				await (web as WebPage | null)?.close();
			}
		},
		{ repos: ["shop-app"], ...options },
	);
}

/** No error toast on the page and no page error, in the browser or the app. */
async function noErrors(web: WebPage, app: Desktop) {
	const toasts = await web.page.evaluate(() =>
		[
			...document.querySelectorAll('[data-sonner-toast][data-type="error"]'),
		].map((toast) => (toast.textContent ?? "").trim()),
	);
	expect(toasts, "no error toast in the browser").toEqual([]);
	expect(web.pageErrors, "no page error in the browser").toEqual([]);
	expect(app.pageErrors, "no page error in the app").toEqual([]);
}

/** Opens a view of the right sidebar from its "+" menu, as a person does. */
async function openView(web: WebPage, label: string) {
	const toggle = web.page.locator(".workspace-inspector-toggle").first();
	if ((await toggle.getAttribute("aria-expanded")) !== "true")
		await toggle.click();
	await web.page
		.locator('button[aria-label="Open workspace view"]')
		.first()
		.click();
	await web.page
		.getByRole("menuitem", { name: label, exact: true })
		.first()
		.click();
	await delay(300);
}

/** The Files tree's file names. */
const treeFiles = (web: WebPage) =>
	web.page.evaluate(() =>
		[
			...document.querySelectorAll(
				".files-inspector .file-tree-file .file-tree-name",
			),
		].map((e) => (e.textContent ?? "").trim()),
	);

/** A file of the chat's worktree on the computer's disk (the worktree git made for it). */
function worktreeFile(app: Desktop, chatId: string, file: string) {
	const repo = app.repos["shop-app"] as string;
	const listing = execFileSync("git", [
		"-C",
		repo,
		"worktree",
		"list",
		"--porcelain",
	])
		.toString()
		.split("\n")
		.filter((line) => line.startsWith("worktree "))
		.map((line) => line.slice("worktree ".length));
	const directory = listing.find((dir) => dir.includes(chatId.slice(0, 8)));
	if (!directory) return null;
	try {
		return readFileSync(join(directory, file), "utf8");
	} catch {
		return null;
	}
}

/** A project on the computer with one chat whose turn wrote `notes.md`. */
async function chatThatWroteAFile(app: Desktop) {
	await app.addProjectFromFolder();
	const text = "Add the notes file";
	app.model.script = (request) =>
		request.lastUser.includes(text)
			? request.toolsSince === 0
				? {
						tool: {
							name: "write",
							input: { path: "notes.md", content: "hello from the turn\n" },
						},
					}
				: { text: `Echo: ${text}` }
			: undefined;
	const chat = await app.startChat(text, { folder: "shop-app" });
	await app.waitForReply(chat.chatId, text);
	return chat.chatId;
}

/** Opens Settings › This computer in the app, where Other devices lists the browsers. */
async function openComputerSettings(app: Desktop) {
	await app.c.send("Page.navigate", {
		url: `${context.origin}/?settings=computer`,
	});
	await app.ready();
	const end = Date.now() + 30_000;
	while (Date.now() < end) {
		if (
			await app.c.eval<boolean>(
				"Boolean(document.querySelector('[data-kind=remote-access] [data-remote-browser]'))",
				false,
			)
		)
			return;
		await delay(250);
	}
	throw new Error("Settings › This computer never listed the browser");
}

/** Flips one scope's switch for the (only) allowed browser in the app's Settings. */
async function flipScope(app: Desktop, scope: string) {
	const clicked = await app.c.eval<boolean>(
		`(() => { const s = document.querySelector('[data-kind=remote-access] [data-remote-browser] [data-scope=${scope}] button[role=switch]'); if (!s) return false; s.click(); return true; })()`,
		false,
	);
	expect(clicked, `the ${scope} switch in Settings`).toBe(true);
	await delay(500);
}

test("from the web, Files lists and opens a file of a chat on the computer, and Diff shows the turn's change", () =>
	withWeb("web-files-diff", async (app, open) => {
		const chatId = await chatThatWroteAFile(app);
		const web = await open();
		await web.openThread(chatId);
		expect(await web.shows("Echo: Add the notes file")).toBe(true);
		await openView(web, "Files");
		const listed = await web.until(
			() => treeFiles(web),
			(names) => names.includes("notes.md") && names.includes("README.md"),
			30_000,
		);
		expect(listed.last, "the chat's worktree, read from the computer").toEqual(
			expect.arrayContaining(["notes.md", "README.md"]),
		);
		await web.page
			.locator(".files-inspector .file-tree-file", { hasText: "notes.md" })
			.first()
			.click();
		expect(
			await web.shows("hello from the turn", 30_000),
			"the file's text, read from the computer",
		).toBe(true);
		await openView(web, "Diff");
		const changed = await web.until(
			() =>
				web.page.evaluate(() =>
					[
						...document.querySelectorAll(".diff-inspector .file-change-name"),
					].map((e) => (e.textContent ?? "").trim()),
				),
			(names) => names.includes("notes.md"),
			30_000,
		);
		expect(changed.last, "the turn's change in Diff").toContain("notes.md");
	}));

test("from the web, saving a file needs Edit files granted on the computer: refused until Settings there turns it on, then saved on its disk", () =>
	withWeb("web-files-edit-scope", async (app, open) => {
		const chatId = await chatThatWroteAFile(app);
		const web = await open();
		await web.openThread(chatId);
		await openView(web, "Files");
		await web.until(
			() => treeFiles(web),
			(names) => names.includes("notes.md"),
			30_000,
		);
		await web.page
			.locator(".files-inspector .file-tree-file", { hasText: "notes.md" })
			.first()
			.click();
		expect(await web.shows("hello from the turn", 30_000)).toBe(true);
		const save = async (text: string) => {
			// A Markdown file opens as its preview: switch to its text, as a person does.
			const code = web.page
				.locator(".files-inspector .file-preview-switch button", {
					hasText: "Code",
				})
				.first();
			if (
				(await code.count()) &&
				(await code.getAttribute("aria-pressed")) !== "true"
			)
				await code.click();
			const editor = web.page.locator(".files-inspector .cm-content").first();
			await editor.click();
			await web.page.keyboard.press("ControlOrMeta+a");
			await web.page.keyboard.type(text);
			await web.page
				.locator(".files-inspector .file-editor-save", { hasText: "Save" })
				.first()
				.click();
		};
		// Never on by default: the computer refuses (a development run never says yes to its question).
		await save("edited from the web");
		expect(
			await web.shows(
				"Allow Edit files for this browser on your computer.",
				20_000,
			),
			"the refusal names the scope to grant",
		).toBe(true);
		// The person turns Edit files on for this browser in the app's Settings.
		await openComputerSettings(app);
		await flipScope(app, "edit");
		await save("edited from the web");
		const disk = await web.until(
			async () => worktreeFile(app, chatId, "notes.md"),
			(text) => text === "edited from the web",
			20_000,
		);
		expect(disk.last, "saved on the computer's disk").toBe(
			"edited from the web",
		);
	}));

/** The web Terminal tab's text (xterm draws its rows as DOM). */
const terminalText = (web: WebPage) =>
	web.page.evaluate(() =>
		[...document.querySelectorAll(".terminal-inspector .xterm-rows > div")]
			.map((row) => row.textContent ?? "")
			.join("\n"),
	);

/** Whether the app's banner says another device is using this computer. */
const bannerShown = (app: Desktop) =>
	app.c.eval<boolean>(
		"Boolean(document.querySelector('.remote-sessions-banner'))",
		false,
	);

test("from the web, a terminal on the computer needs Terminal granted there: refused until Settings turns it on, then commands round-trip, the app shows it with Stop, and Revoke cuts it", () =>
	withWeb("web-terminal-scope", async (app, open) => {
		const chatId = await chatThatWroteAFile(app);
		const web = await open();
		await web.openThread(chatId);
		await openView(web, "Terminal");
		// Never on by default: the computer refuses (a development run never says yes to its question).
		expect(
			await web.shows(
				"Allow Terminal for this browser on your computer.",
				20_000,
			),
			"the refusal names the scope to grant",
		).toBe(true);
		expect(await bannerShown(app), "no banner while refused").toBe(false);
		// The person turns Terminal on for this browser in the app's Settings.
		await openComputerSettings(app);
		await flipScope(app, "terminal");
		await web.page
			.getByRole("button", { name: "Restart terminal" })
			.first()
			.click();
		await web.until(
			() =>
				web.page.evaluate(
					() =>
						document
							.querySelector(".terminal-inspector-frame")
							?.getAttribute("data-connected") === "true",
				),
			(connected) => connected,
			20_000,
		);
		await web.page.locator(".terminal-inspector .xterm").first().click();
		// A command typed on the web runs on the computer, in the chat's worktree.
		await web.page.keyboard.type("echo ytimesy-$((6*7)) && ls\r");
		const ran = await web.until(
			() => terminalText(web),
			(text) => text.includes("ytimesy-42") && text.includes("notes.md"),
			30_000,
		);
		expect(ran.last, "the computer's shell answered").toContain("ytimesy-42");
		// Round trips: a keystroke burst out, its echo back.
		// Round trips, timed in the page: typed text until the shell echoes it,
		// and Enter until the command's output shows.
		const seen = (mark: string, times: number) =>
			web.page.waitForFunction(
				([text, count]) =>
					[
						...document.querySelectorAll(
							".terminal-inspector .xterm-rows > div",
						),
					]
						.map((row) => row.textContent ?? "")
						.join("\n")
						.split(text as string).length > (count as number),
				[mark, times] as const,
				{ polling: 5, timeout: 15_000 },
			);
		const echoes: number[] = [];
		const runs: number[] = [];
		for (let i = 0; i < 5; i++) {
			const mark = `rt${i}x${Date.now() % 100_000}`;
			const typed = Date.now();
			await web.page.keyboard.type(`echo ${mark}`);
			await seen(mark, 1);
			echoes.push(Date.now() - typed);
			const entered = Date.now();
			await web.page.keyboard.press("Enter");
			await seen(mark, 2);
			runs.push(Date.now() - entered);
		}
		const median = (values: number[]) =>
			[...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
		const line = `terminal over the channel (local stack), ms: keystrokes to echo ${echoes.join(", ")} (median ${median(echoes)}); Enter to output ${runs.join(", ")} (median ${median(runs)})`;
		console.log(`[e2e] ${line}`);
		keepMeasure("terminal-latency.txt", line);
		// The app shows that a browser holds a terminal here.
		const banner = await web.until(
			() => bannerShown(app),
			(shown) => shown,
			10_000,
		);
		expect(banner.last, "the app's banner with Stop").toBe(true);
		// Revoke in the app's Settings ends the shell and the page says so.
		const revoked = await app.c.eval<boolean>(
			"(() => { const b = document.querySelector('[data-kind=remote-access] [data-remote-revoke]'); if (!b) return false; b.click(); return true; })()",
			false,
		);
		expect(revoked, "the Revoke button in Settings").toBe(true);
		expect(
			await web.shows("Your computer stopped this browser's access.", 20_000),
			"the page says the computer stopped it",
		).toBe(true);
		const gone = await web.until(
			() => bannerShown(app),
			(shown) => !shown,
			10_000,
		);
		expect(gone.last, "the banner goes with the shell").toBe(false);
	}));

/** A page on this computer for the built-in browser: a box to type in and a button that reports what it holds. */
async function testSite() {
	const got: string[] = [];
	const page = `<!doctype html><title>Remote test</title>
<style>body{margin:0;font:20px sans-serif}#q{position:absolute;left:0;top:0;width:100%;height:120px;font-size:40px;box-sizing:border-box}#go{position:absolute;left:0;top:140px;width:100%;height:300px;font-size:40px}#out{position:absolute;top:460px;left:0;font-size:40px}</style>
<input id="q"><button id="go">Send</button><div id="out"></div>
<script>let n=0;go.onclick=()=>{fetch('/got?q='+encodeURIComponent(q.value));out.textContent='clicked '+(++n)}</script>`;
	const server = createServer((request, response) => {
		const url = new URL(request.url ?? "/", "http://127.0.0.1");
		if (url.pathname === "/got") got.push(url.searchParams.get("q") ?? "");
		response.writeHead(200, { "content-type": "text/html" });
		response.end(url.pathname === "/" ? page : "ok");
	});
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	const port = (server.address() as AddressInfo).port;
	return { url: `http://127.0.0.1:${port}/`, got, close: () => server.close() };
}

/** Clicks the web's picture of the page at a point of the page (its CSS pixels). */
async function clickPage(web: WebPage, x: number, y: number) {
	const box = await web.page.evaluate(() => {
		const image = document.querySelector(
			".remote-browser-frame",
		) as HTMLImageElement | null;
		if (!image) return null;
		const rect = image.getBoundingClientRect();
		return {
			left: rect.left,
			top: rect.top,
			width: rect.width,
			height: rect.height,
			pageWidth: Number(image.dataset.pageWidth),
			pageHeight: Number(image.dataset.pageHeight),
		};
	});
	if (!box?.pageWidth) throw new Error("No picture of the page");
	const scale = Math.min(
		box.width / box.pageWidth,
		box.height / box.pageHeight,
	);
	await web.page.mouse.click(
		box.left + (box.width - box.pageWidth * scale) / 2 + x * scale,
		box.top + (box.height - box.pageHeight * scale) / 2 + y * scale,
	);
}

const frameAt = (web: WebPage) =>
	web.page.evaluate(() =>
		Number(
			(document.querySelector(".remote-browser-frame") as HTMLElement | null)
				?.dataset.frameAt ?? 0,
		),
	);

test("from the web, the computer's built-in browser is watched live, and taken over only with Control browser granted there: clicks and typing reach the page, the app shows it with Stop, and Revoke cuts it", () =>
	withWeb("web-browser-scope", async (app, open) => {
		const site = await testSite();
		try {
			const chatId = await chatThatWroteAFile(app);
			const web = await open();
			await web.openThread(chatId);
			await openView(web, "Browser");
			expect(
				await web.shows(
					"No page is open for this chat on your computer.",
					20_000,
				),
				"watching needs only Read: the chat has no page yet",
			).toBe(true);
			const take = web.page
				.locator(".remote-browser .remote-browser-control")
				.first();
			await take.click();
			expect(
				await web.shows(
					"Allow Control browser for this browser on your computer.",
					20_000,
				),
				"taking it over is refused until granted",
			).toBe(true);
			await openComputerSettings(app);
			await flipScope(app, "browser");
			expect(
				await web.page.evaluate(
					() =>
						document
							.querySelector(".remote-browser")
							?.getAttribute("data-end-code") ?? null,
				),
				"the watch is still on",
			).toBeNull();
			await take.click();
			const address = web.page.locator(
				'.remote-browser input[aria-label="Address"]',
			);
			await address.waitFor({ timeout: 20_000 });
			await address.fill(site.url);
			await address.press("Enter");
			const shown = await web.until(
				() =>
					web.page.evaluate(
						() =>
							(
								document.querySelector(
									".remote-browser-frame",
								) as HTMLImageElement | null
							)?.alt ?? "",
					),
				(alt) => alt === "Remote test",
				30_000,
			);
			expect(shown.last, "the page, pictured from the computer").toBe(
				"Remote test",
			);
			// Clicks and typing on the picture reach the page on the computer.
			await clickPage(web, 300, 60);
			await web.page.keyboard.type("hello");
			await delay(500);
			const before = await frameAt(web);
			const clicked = Date.now();
			await clickPage(web, 300, 290);
			const sent = await web.until(
				async () => site.got,
				(got) => got.includes("hello"),
				20_000,
			);
			expect(sent.last, "the page sent what was typed on the web").toContain(
				"hello",
			);
			const changed = await web.page.waitForFunction(
				(at) =>
					Number(
						(
							document.querySelector(
								".remote-browser-frame",
							) as HTMLElement | null
						)?.dataset.frameAt ?? 0,
					) > (at as number),
				before,
				{ polling: 5, timeout: 15_000 },
			);
			await changed.dispose();
			const clickToPicture = Date.now() - clicked;
			const ages: number[] = [];
			for (let i = 0; i < 3; i++) {
				const at = await frameAt(web);
				await clickPage(web, 300, 290);
				await web.page.waitForFunction(
					(last) =>
						Number(
							(
								document.querySelector(
									".remote-browser-frame",
								) as HTMLElement | null
							)?.dataset.frameAt ?? 0,
						) > (last as number),
					at,
					{ polling: 5, timeout: 15_000 },
				);
				ages.push(
					await web.page.evaluate(() =>
						Number(
							(
								document.querySelector(
									".remote-browser-frame",
								) as HTMLElement | null
							)?.dataset.frameAge ?? -1,
						),
					),
				);
			}
			const line = `browser over the channel (local stack), ms: click to new picture ${clickToPicture}; picture age on arrival ${ages.join(", ")}`;
			console.log(`[e2e] ${line}`);
			keepMeasure("browser-latency.txt", line);
			const banner = await web.until(
				() => bannerShown(app),
				(on) => on,
				10_000,
			);
			expect(banner.last, "the app's banner with Stop").toBe(true);
			const revoked = await app.c.eval<boolean>(
				"(() => { const b = document.querySelector('[data-kind=remote-access] [data-remote-revoke]'); if (!b) return false; b.click(); return true; })()",
				false,
			);
			expect(revoked, "the Revoke button in Settings").toBe(true);
			expect(
				await web.shows("Your computer stopped this browser's access.", 20_000),
				"the page says the computer stopped it",
			).toBe(true);
			const gone = await web.until(
				() => bannerShown(app),
				(on) => !on,
				10_000,
			);
			expect(gone.last, "the banner goes with the control").toBe(false);
		} finally {
			site.close();
		}
	}));

test("an app from before the channel: the web says to update it, and the chat still reads", () =>
	withWeb(
		"web-old-app",
		async (app, open) => {
			const chatId = await chatThatWroteAFile(app);
			const web = await open();
			await web.openThread(chatId);
			expect(await web.shows("Echo: Add the notes file")).toBe(true);
			await openView(web, "Files");
			expect(
				await web.shows(
					"Update ytimesy on your computer to use this here.",
					20_000,
				),
				"a plain line, not an error",
			).toBe(true);
			// Nothing else broke: the chat still reads live from the computer.
			expect(await web.shows("Echo: Add the notes file", 2_000)).toBe(true);
		},
		{ env: { YTIMESY_DEV_APP_BEFORE_CHANNEL: "1" } },
	));
