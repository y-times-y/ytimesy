import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// The control matrix (the owner's ask of 2026-12-12: journeys tested stories,
// not every control, and switching the model of a Mac chat on the web did
// nothing). For a Mac chat opened from the web, and the same chat in the app,
// every control a person can touch is used and its EFFECT is checked: what the
// computer received (the scripted model's requests) or what persisted after a
// reload, never only that the page changed. A control that is not offered for
// a Mac chat on the web must be hidden, or disabled with a plain line; a click
// that silently does nothing is the failure.
//
// Send, Stop and attaching a file from the web have their own journeys
// (web-parity.e2e.ts: web-open-and-send, web-stop, web-attachment); the
// Super agent row and "+" are in web-parity too and checked here again only
// for their effect from a Mac chat.

type Result = { control: string; problem: string | null };

/** Runs each check, keeps going after a failed one, and logs the matrix. */
async function matrix(
	side: string,
	checks: readonly [string, () => Promise<string | null>][],
) {
	const results: Result[] = [];
	for (const [control, check] of checks) {
		let problem: string | null;
		try {
			problem = await check();
		} catch (error) {
			problem = `threw: ${String(error).slice(0, 300)}`;
		}
		results.push({ control, problem });
		console.log(
			`[e2e] control matrix ${side}: ${control}: ${problem ? `FAILS (${problem})` : "ok"}`,
		);
	}
	return results.filter((result) => result.problem);
}

const slug = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, "-");

/** A finished chat in a project of the computer, made in the app. */
async function macChat(app: Desktop) {
	const project = await app.addProjectFromFolder();
	const chat = await app.startChat("Write the release notes", {
		folder: "shop-app",
	});
	await app.waitForReply(chat.chatId, "Write the release notes");
	return { project, chatId: chat.chatId };
}

/** The request the computer's model got for a message, once it came. */
async function requestFor(app: Desktop, text: string, ms = 30_000) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		const found = app.model.requestsFor(text)[0];
		if (found) return found;
		await delay(300);
	}
	return undefined;
}

test("control matrix, web: every control on a Mac chat opened from the browser does what it says, or is hidden or says why not", () =>
	journey(
		context,
		"control-matrix-web",
		async (app) => {
			const { project, chatId } = await macChat(app);
			const title = (await app.chats()).find((c) => c.id === chatId)?.title;
			const web = await WebPage.open(context);
			const send = async (text: string) => {
				app.model.sent.add(text);
				await web.send(text);
				return web.shows(`Echo: ${text}`, 30_000);
			};
			try {
				await web.openThread(chatId);
				await web.shows("Echo: Write the release notes");
				const failures = await matrix("web", [
					[
						'"+": a new chat from a Mac chat starts on that computer, in its project\'s folder',
						async () => {
							// The person lets their other devices start chats there (the app's
							// Settings); with it off the web says so (web-remote-starts-off).
							const db = new pg.Client({
								connectionString: context.databaseUrl,
							});
							await db.connect();
							await db.query("update local_device set remote_starts = true");
							await db.end();
							await web.openThread(chatId);
							await web.newChat();
							const place = await web.until(
								() => web.composerPlace(),
								(shown) => shown.folder.includes("shop-app"),
								// The setting reaches the page with its next read of the computers (every 30 s).
								60_000,
							);
							return place.ok
								? null
								: `new chat place ${JSON.stringify(place.last)}`;
						},
					],
					[
						"Super agent row: opens the project's Super agent on the computer (no reload before it; after one, see the known-bug journey below)",
						async () => {
							await web.openThread(chatId);
							const y2 = (await app.projects()).find(
								(p) => p.id === project.id,
							)?.y2ChatId;
							const path = await web.openSuperAgent(project.id);
							return y2 && path.endsWith(y2)
								? null
								: `opened ${path}, not ${y2}`;
						},
					],
					[
						"model picker: the next send goes on the model picked",
						async () => {
							await web.openThread(chatId);
							const label = await web.pickModel(1);
							const text = "Matrix web: after the model pick";
							await send(text);
							const asked = (await requestFor(app, text))?.model ?? null;
							if (!asked?.includes(slug(label)))
								return `picked ${label}, the computer was asked for ${asked}`;
							await web.reload();
							await web.openThread(chatId);
							const shown = await web.composerModel();
							return shown.includes(label)
								? null
								: `after a reload the composer shows ${shown}, not ${label}`;
						},
					],
					[
						"reasoning: the next send asks for the reasoning picked",
						async () => {
							await web.page.locator("#session-harness-select").first().click();
							const high = web.page
								.locator('.reasoning-slider button[aria-label="High"]')
								.first();
							if (!(await high.count()))
								return "no reasoning choice in the picker";
							await high.click();
							await web.page.keyboard.press("Escape").catch(() => undefined);
							await delay(400);
							const text = "Matrix web: after the reasoning pick";
							await send(text);
							const effort = (await requestFor(app, text))?.effort ?? null;
							return effort?.toLowerCase().includes("high")
								? null
								: `picked High, the computer's request asked for ${effort}`;
						},
					],
					[
						"queue: a message sent while a turn runs is run after it",
						async () => {
							const first = "Matrix web: a long turn";
							const queued = "Matrix web: sent while it runs";
							const release = app.model.hold(first);
							app.model.sent.add(first);
							await web.send(first);
							await app.waitForState(chatId, "running", 30_000);
							app.model.sent.add(queued);
							await web.send(queued);
							await delay(1500);
							const early = app.model.requestsFor(queued).length;
							release();
							const ran = await web.shows(`Echo: ${queued}`, 45_000);
							if (early) return "the queued message ran before the turn ended";
							return ran ? null : "the queued message never ran";
						},
					],
					[
						"place toggle: moving a Mac chat from the browser is disabled with a plain line, and the chat stays on the computer",
						async () => {
							const options = await web.page.evaluate(() =>
								[
									...document.querySelectorAll(
										"[data-kind=chat-place] [role=radio]",
									),
								].map((radio) => ({
									checked: radio.getAttribute("aria-checked") === "true",
									disabled:
										radio.getAttribute("aria-disabled") === "true" ||
										(radio as HTMLButtonElement).disabled,
									// The line saying why: the option's own words, title or description.
									text: [
										radio.textContent,
										radio.getAttribute("title"),
										radio.getAttribute("aria-label"),
										document.getElementById(
											radio.getAttribute("aria-describedby") ?? "",
										)?.textContent,
										radio.closest("[data-kind=chat-place]")?.textContent,
									]
										.filter(Boolean)
										.join(" | ")
										.trim(),
								})),
							);
							const other = options.find((option) => !option.checked);
							if (!other)
								return `no other place offered: ${JSON.stringify(options)}`;
							if (!other.disabled) {
								await web.page
									.locator(
										"[data-kind=chat-place] [role=radio][aria-checked=false]",
									)
									.first()
									.click();
								await delay(3000);
							}
							const still = (await app.chats()).some((c) => c.id === chatId);
							if (!still) return "the chat left the computer";
							if (
								other.disabled &&
								!/move|open|only|can't|cannot/i.test(other.text)
							)
								return `disabled without a line: ${other.text}`;
							return null;
						},
					],
					[
						"pin: a pinned chat is still pinned after a reload",
						async () => {
							await web.openSidebar();
							// The row's actions show when the pointer is on it, as for a person.
							await web.page
								.locator(`li.sidebar-chat-row[data-chat-id="${chatId}"]`)
								.first()
								.hover();
							await web.page
								.locator(`button[aria-label="Pin ${title}"]`)
								.first()
								.click({ timeout: 10_000 });
							await web.reload();
							// The computer's chats are read after the page loads: its row comes first.
							await web.openSidebar();
							await web.page
								.locator(`li.sidebar-chat-row[data-chat-id="${chatId}"]`)
								.first()
								.waitFor({ timeout: 30_000 });
							const pinned = await web.until(
								() =>
									web.page
										.locator(`button[aria-label="Unpin ${title}"]`)
										.count(),
								(count) => count > 0,
								10_000,
							);
							return pinned.ok ? null : "not pinned after the reload";
						},
					],
					[
						"rename and archive: not offered for a Mac chat in the browser (hidden, not a silent no-op)",
						async () => {
							// Without its row there is nothing to look at: that is no pass.
							await web.page
								.locator(`li.sidebar-chat-row[data-chat-id="${chatId}"]`)
								.first()
								.waitFor({ timeout: 30_000 });
							const shown = await web.page.evaluate(
								(id) =>
									[
										...document.querySelectorAll(
											`li.sidebar-chat-row[data-chat-id="${id}"] button`,
										),
									]
										.map((b) => b.getAttribute("aria-label") ?? "")
										.filter((label) => /^(Rename|Archive) /.test(label)),
								chatId,
							);
							return shown.length ? `offered: ${shown.join(", ")}` : null;
						},
					],
					[
						"right panel: each card opens its view with no error",
						async () => {
							await web.openThread(chatId);
							// The right sidebar as a person opens it (a reload may leave it closed).
							await web.page
								.locator('button[aria-label="Open right sidebar"]')
								.first()
								.click({ timeout: 3000 })
								.catch(() => undefined);
							await delay(800);
							const cards = web.page.locator(".overview-card:visible");
							const count = await cards.count();
							if (!count) return "no cards in the right panel";
							const broken: string[] = [];
							for (let index = 0; index < count; index++) {
								const card = web.page
									.locator(".overview-card:visible")
									.nth(index);
								const name = (
									(await card.locator("strong").textContent()) ?? ""
								).trim();
								// A card a person cannot click (covered, off screen) is a failure of its own.
								const clickable = await card
									.click({ trial: true, timeout: 5000 })
									.then(
										() => true,
										() => false,
									);
								if (!clickable) {
									await web.shot(`control-matrix-card-${name}`);
									broken.push(
										`${name}: cannot be clicked (covered or off screen)`,
									);
									continue;
								}
								await card.click();
								await delay(1500);
								const view = await web.page.evaluate(
									() =>
										document
											.querySelector("[data-inspector-view]")
											?.getAttribute("data-inspector-view") ?? "",
								);
								const failed = await web.page.evaluate(() =>
									Boolean(
										document.querySelector(
											"[data-route-error], [data-chat-recover]",
										) ||
											document.body.innerText.includes("Something went wrong"),
									),
								);
								if (view === "overview" || failed)
									broken.push(
										`${name}: view ${view}${failed ? ", error" : ""}`,
									);
								await web.page
									.locator(".inspector-tabs > button")
									.first()
									.click()
									.catch(() => undefined);
								await delay(500);
							}
							return broken.length ? broken.join("; ") : null;
						},
					],
					[
						"copy reply: the reply's text is copied",
						async () => {
							await web.page.evaluate(() => {
								(window as { __e2eCopied?: string }).__e2eCopied = "";
								navigator.clipboard.writeText = async (text: string) => {
									(window as { __e2eCopied?: string }).__e2eCopied = text;
								};
							});
							const reply = web.page.locator("[data-role=assistant]").last();
							await reply.hover();
							await web.page
								.locator('button[aria-label="Copy reply"]')
								.last()
								.click({ timeout: 10_000 });
							const copied = await web.page.evaluate(
								() => (window as { __e2eCopied?: string }).__e2eCopied ?? "",
							);
							return copied.includes("Echo:")
								? null
								: `copied "${copied.slice(0, 80)}"`;
						},
					],
				]);
				expect(failures, "controls whose effect did not happen").toEqual([]);
			} catch (error) {
				await web.keepEvidence("control-matrix-web");
				throw error;
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"] },
	));

test("control matrix, app: every control on a Mac chat in the app does what it says, and the browser sees it", () =>
	journey(
		context,
		"control-matrix-app",
		async (app) => {
			const { chatId } = await macChat(app);
			await app.openThread(chatId);
			const send = async (text: string) => {
				await app.send(text);
				await app.waitForReply(chatId, text);
			};
			const click = (selector: string) =>
				app.c.eval<boolean>(
					`(() => { const e = document.querySelector(${JSON.stringify(selector)}); if (!e) return false; e.click(); return true; })()`,
					false,
				);
			const failures = await matrix("app", [
				[
					"model picker: the next send goes on the model picked",
					async () => {
						const label = await app.pickModel(1);
						const text = "Matrix app: after the model pick";
						await send(text);
						const asked = (await requestFor(app, text))?.model ?? null;
						return asked?.includes(slug(label))
							? null
							: `picked ${label}, the model was asked for ${asked}`;
					},
				],
				[
					"reasoning: the next send asks for the reasoning picked",
					async () => {
						await click("#session-harness-select");
						await delay(800);
						const picked = await app.c.eval<boolean>(
							`(() => { const e = document.querySelector('.reasoning-slider button[aria-label="High"]'); if (!e) return false; e.click(); return true; })()`,
							false,
						);
						if (!picked) return "no reasoning choice in the picker";
						await app.c
							.send("Input.dispatchKeyEvent", {
								type: "rawKeyDown",
								key: "Escape",
								code: "Escape",
								windowsVirtualKeyCode: 27,
							})
							.catch(() => undefined);
						await delay(400);
						const text = "Matrix app: after the reasoning pick";
						await send(text);
						const effort = (await requestFor(app, text))?.effort ?? null;
						return effort?.toLowerCase().includes("high")
							? null
							: `picked High, the request asked for ${effort}`;
					},
				],
				[
					"queue: a message sent while a turn runs is run after it",
					async () => {
						const first = "Matrix app: a long turn";
						const queued = "Matrix app: sent while it runs";
						const release = app.model.hold(first);
						await app.send(first);
						await app.waitForState(chatId, "running", 30_000);
						await app.send(queued);
						await delay(1500);
						const early = app.model.requestsFor(queued).length;
						release();
						await app
							.waitForReply(chatId, queued, 45_000)
							.catch(() => undefined);
						if (early) return "the queued message ran before the turn ended";
						return app.model.requestsFor(queued).length
							? null
							: "the queued message never ran";
					},
				],
				[
					"rename: the new title is in the computer's store and the browser's row",
					async () => {
						const title = (await app.chats()).find(
							(c) => c.id === chatId,
						)?.title;
						await app.openSidebar();
						if (!(await click(`button[aria-label="Rename ${title}"]`)))
							return "no Rename on the row";
						await delay(300);
						await app.c.eval(
							`(() => { const input = document.querySelector('input.sidebar-chat-edit'); input.select(); })()`,
							false,
						);
						await app.c.send("Input.insertText", {
							text: "Renamed in the matrix",
						});
						await app.c.send("Input.dispatchKeyEvent", {
							type: "rawKeyDown",
							key: "Enter",
							code: "Enter",
							windowsVirtualKeyCode: 13,
						});
						await delay(1500);
						const stored = (await app.chats()).find(
							(c) => c.id === chatId,
						)?.title;
						if (stored !== "Renamed in the matrix")
							return `the store's title is ${stored}`;
						const web = await WebPage.open(context);
						try {
							const row = await web.row(chatId, 30_000);
							return row?.title === "Renamed in the matrix"
								? null
								: `the browser's row says ${row?.title}`;
						} finally {
							await web.close();
						}
					},
				],
				[
					"pin: a pinned chat is still pinned after a reload",
					async () => {
						const title = (await app.chats()).find(
							(c) => c.id === chatId,
						)?.title;
						await app.openSidebar();
						if (!(await click(`button[aria-label="Pin ${title}"]`)))
							return "no Pin on the row";
						await app.reload();
						await app.openSidebar();
						return (await app.c.eval<boolean>(
							`Boolean(document.querySelector('button[aria-label="Unpin ${title}"]'))`,
							false,
						))
							? null
							: "not pinned after the reload";
					},
				],
				[
					"right panel: each card opens its view with no error",
					async () => {
						await app.openThread(chatId);
						await click('button[aria-label="Open right sidebar"]');
						await delay(800);
						const count = await app.c.eval<number>(
							`[...document.querySelectorAll('.overview-card')].filter(e => e.getClientRects().length).length`,
							false,
						);
						if (!count) return "no cards in the right panel";
						const broken: string[] = [];
						for (let index = 0; index < count; index++) {
							const name = await app.c.eval<string>(
								`(() => { const c = [...document.querySelectorAll('.overview-card')].filter(e => e.getClientRects().length)[${index}]; c?.click(); return c?.querySelector('strong')?.textContent ?? ''; })()`,
								false,
							);
							await delay(1500);
							const view = await app.c.eval<string>(
								`document.querySelector('[data-inspector-view]')?.getAttribute('data-inspector-view') ?? ''`,
								false,
							);
							const screen = await app.errorScreen();
							if (view === "overview" || screen)
								broken.push(
									`${name}: view ${view}${screen ? `, ${screen}` : ""}`,
								);
							await click(".inspector-tabs > button");
							await delay(500);
						}
						return broken.length ? broken.join("; ") : null;
					},
				],
				[
					"copy reply: the reply's text is copied",
					async () => {
						await app.c.eval(
							`(() => { window.__e2eCopied = ''; navigator.clipboard.writeText = async (t) => { window.__e2eCopied = t; }; })()`,
							false,
						);
						const clicked = await app.c.eval<boolean>(
							`(() => { const b = [...document.querySelectorAll('button[aria-label="Copy reply"]')].at(-1); if (!b) return false; b.click(); return true; })()`,
							false,
						);
						if (!clicked) return "no Copy reply on the reply";
						await delay(300);
						const copied = await app.c.eval<string>(
							"window.__e2eCopied ?? ''",
							false,
						);
						return copied.includes("Echo:")
							? null
							: `copied "${copied.slice(0, 80)}"`;
					},
				],
			]);
			expect(failures, "controls whose effect did not happen").toEqual([]);
		},
		{ repos: ["shop-app"] },
	));

// Archive on a Mac chat in the app takes it off the list, after a reload too
// (it was a silent no-op for any chat but an untouched import: store.ts hideChat).
test("archive on a Mac chat in the app takes it off the list, here and in the browser", () =>
	journey(
		context,
		"control-matrix-archive",
		async (app) => {
			const { chatId } = await macChat(app);
			// As in the control matrix: another chat open, so this row is a plain row of the list.
			await app.startChat("Another chat", { folder: "shop-app" });
			await app.openSidebar();
			const archive = `li.sidebar-chat-row[data-chat-id="${chatId}"] button[aria-label^="Archive "]`;
			let clicked = false;
			for (let i = 0; i < 40 && !clicked; i++) {
				clicked = await app.c.eval<boolean>(
					`(() => { const e = document.querySelector(${JSON.stringify(archive)}); if (!e) return false; e.click(); return true; })()`,
					false,
				);
				if (!clicked) await delay(500);
			}
			if (!clicked)
				throw new Error(
					`no Archive on the row: ${await app.c.eval<string>(`[...document.querySelectorAll('li.sidebar-chat-row[data-chat-id="${chatId}"] button')].map(b => b.getAttribute('aria-label')).join(', ')`, false)}`,
				);
			await delay(1500);
			await app.reload();
			const still = Boolean(await app.row(chatId, 3000));
			expect(still, "still in the app's sidebar after a reload").toBe(false);
			const web = await WebPage.open(context);
			try {
				await web.openSettled();
				// The computer's list is in (the other chat is listed) before the archived one is looked for.
				await web.until(
					() => web.threadIds(),
					(ids) => ids.length > 0,
					60_000,
				);
				expect(
					await web.row(chatId, 5000),
					"still in the browser's sidebar",
				).toBeNull();
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"], expectedToasts: [/^Archived/] },
	));

// From the web, after a reload on a Mac chat's address, one click on the
// project's Super agent row opens it, and one click on "+" starts a new chat
// (both did nothing on the first click before: the reload's address still
// waited for the computer's list, and opened that chat again over the click).
test('from the web, after a reload on a Mac chat, one click on the Super agent row opens it and "+" starts a new chat', () =>
	journey(
		context,
		"control-matrix-y2-after-reload",
		async (app) => {
			const { project, chatId } = await macChat(app);
			const y2 = (await app.projects()).find((p) => p.id === project.id)
				?.y2ChatId as string;
			const web = await WebPage.open(context);
			try {
				await web.openThread(chatId);
				await web.reload();
				await delay(1500);
				await web.page
					.locator(
						`.sidebar-y2-row[data-project-id="${project.id}"] button.sidebar-chat`,
					)
					.first()
					.click();
				const opened = await web.until(
					async () => web.path(),
					(path) => path.endsWith(y2),
					10_000,
				);
				// "+" from the same chat after a reload: a new chat, or nothing.
				await web.page.goto(`${context.origin}/thread/${chatId}`, {
					waitUntil: "domcontentloaded",
				});
				await web.settle();
				await delay(1500);
				await web.page.locator(".sidebar-section-add").first().click();
				const fresh = await web.until(
					async () => web.path(),
					(path) => !path.endsWith(chatId),
					10_000,
				);
				expect(
					`Super agent row, one click: ${opened.ok ? "opened" : `still on ${opened.last}`}; "+": ${fresh.ok ? "new chat" : `still on ${fresh.last}`}`,
				).toBe('Super agent row, one click: opened; "+": new chat');
			} finally {
				await web.close();
			}
		},
		{ repos: ["shop-app"] },
	));
