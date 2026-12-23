import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { cloudChatsOn, RECORDS } from "../cloud-records";
import { type Desktop, journey } from "../harness";
import { holdAnswers } from "../held-answers";
import { readyToMove, type Server, serverOf } from "../move";

const context = inject("e2e");

// Found 2026-12-23 on the live site: a new chat with "This computer", a folder
// and a Claude model picked was sent to the cloud on a GPT model, because the
// server's answers about the account landed after the pick. What the person
// chose decides where a message goes; a late answer never changes it.

/** What the composer shows: the place and the model. */
const shown = (app: Desktop) =>
	app.c.eval<{ place: string; model: string }>(
		`({
			place: (document.querySelector('[data-kind=where-it-runs] button')?.textContent || '').trim(),
			model: (document.querySelector('#session-harness-select')?.textContent || '').trim(),
		})`,
		false,
	);

/** Every place on the server a message's words could be. */
async function onTheServer(server: Server, text: string) {
	const { rows } = await server.client.query<{ n: string }>(
		`select ((select count(*) from agent_session where items::text like $1 or title like $1)
		 + (select count(*) from agent_session_item where item::text like $1))::text n`,
		[`%${text}%`],
	);
	return Number(rows[0]?.n);
}

type Held = Awaited<ReturnType<typeof holdAnswers>>;

/** The held answers land one after the other; what each one changed in the composer. */
async function landOneByOne(app: Desktop, held: Held, newest = false) {
	const changes: string[] = [];
	let before = await shown(app);
	// An answer that lands can make the page ask again: until none is left.
	for (let quiet = 0; quiet < 4; ) {
		const answer = await held.landNext(undefined, newest);
		await delay(500);
		if (!answer) {
			quiet++;
			continue;
		}
		quiet = 0;
		const now = await shown(app);
		if (now.place !== before.place || now.model !== before.model)
			changes.push(
				`${before.place} / ${before.model} -> ${now.place} / ${now.model} after ${answer}`,
			);
		before = now;
	}
	return changes;
}

type Steps = {
	readonly idFirst?: true;
	readonly afterEnter?: true;
	readonly newestFirst?: true;
	/** Held from the page's load on, with the chat it opens by itself. */
	readonly fromLoad?: true;
	/** An empty chat is open when "New chat" is clicked: the server gives it again. */
	readonly emptyOpen?: true;
};

/** The new chat's own id, as the server answers "New chat". */
const NEW_CHAT = /^(?!.*connection).*listedModelId/s;

for (const [when, steps] of Object.entries({
	"before the chat has its id": {},
	"after the chat got its id": { idFirst: true },
	"between Enter and the send": { afterEnter: true },
	"the newest first": { newestFirst: true },
	"after its id, the newest first": { idFirst: true, newestFirst: true },
	"the page's own first reads too": { fromLoad: true },
	"the new chat is the empty one already open": { emptyOpen: true },
	"the empty one already open, after its id": {
		emptyOpen: true,
		idFirst: true,
	},
}) as [string, Steps][])
	test(`a new chat picked for this computer stays there when the server's answers land late: ${when}`, () =>
		journey(
			context,
			`new-chat-place-holds-${when.replaceAll(" ", "-").toLowerCase()}`,
			async (app) => {
				const server = await serverOf(context);
				let undo: (() => Promise<void>) | undefined;
				let held: Held | undefined;
				try {
					const cloud = await cloudChatsOn(
						server,
						RECORDS["a ChatGPT plan"],
						context,
					);
					undo = cloud.undo;
					await readyToMove(app, server, "osprey-app");
					await app.reload();
					if (!steps.fromLoad) {
						await app.openThread(cloud.cloudChat);
						await delay(2000);
					}
					if (steps.emptyOpen) {
						await app.c.eval(
							`document.querySelector('.sidebar-section-add')?.click()`,
							false,
						);
						await delay(4000);
						await app.reload();
					}
					const first = `Remember OSPREY ${when}`;
					held = await holdAnswers(app);
					let changes: string[] = [];
					const started = app.startChatInAddedFolder(first, {
						source: "claude-code",
						noWait: true,
						opened: async () => {
							if (!steps.idFirst) return;
							const end = Date.now() + 15_000;
							while (!(await held?.landNext(NEW_CHAT))) {
								if (Date.now() > end)
									throw new Error("The new chat's id never came");
								await delay(100);
							}
							await delay(800);
						},
						picked: async () => {
							console.log(
								`[e2e] ${when}: picked ${JSON.stringify(await shown(app))}, ${held?.count()} answers held`,
							);
							if (!steps.afterEnter && held)
								changes = await landOneByOne(app, held, steps.newestFirst);
						},
					});
					const { model } = await started.catch(async (error: unknown) => {
						throw new Error(
							`${error instanceof Error ? error.message : error}; the composer: ${JSON.stringify(await shown(app))}; changed: ${JSON.stringify(changes)}`,
						);
					});
					await held.landAll();
					const outcome = async () => ({
						here: app.model.requestsFor(first).map((r) => r.model),
						server: await onTheServer(server, first),
						box: await app.composerText(),
					});
					const end = Date.now() + 30_000;
					let last = await outcome();
					while (!last.here.length && !last.server && Date.now() < end) {
						await delay(500);
						last = await outcome();
					}
					await delay(3000);
					last = await outcome();
					console.log(
						`[e2e] ${when}: ${JSON.stringify({ model, changes, last, shown: await shown(app) })}`,
					);
					expect(last.server, "the message on the server").toBe(0);
					expect(changes, "what late answers changed").toEqual([]);
					expect(last.here, "it ran once, on this computer").toHaveLength(1);
					expect(last.here[0]).toMatch(/claude/);
					expect(await app.composerModel(), "the picked model").toBe(model);
				} finally {
					await held?.stop();
					await undo?.();
					await server.close();
				}
			},
			{ repos: ["osprey-app"], claudeCode: true, codexCli: true },
		));

// The chat's own record can change after the pick too: "New chat" gives the
// empty chat again, and its row comes back on the account's other login.
test("a new chat picked for this computer stays there when its record moves to the ChatGPT plan after the pick", () =>
	journey(
		context,
		"new-chat-place-record-changes",
		async (app) => {
			const server = await serverOf(context);
			let undo: (() => Promise<void>) | undefined;
			try {
				undo = (await cloudChatsOn(server, RECORDS["a ChatGPT plan"], context))
					.undo;
				await readyToMove(app, server, "osprey-app");
				await app.reload();
				const newChat = () =>
					app.c.eval(
						`document.querySelector('.sidebar-section-add')?.click()`,
						false,
					);
				await newChat();
				await delay(4000);
				const empty = (await app.path()).split("/thread/")[1];
				expect(empty, "the empty chat is open").toBeTruthy();
				const record = (harness: string, model: string) =>
					server.client.query(
						"update agent_session set harness=$2, listed_model_id=$3 where id=$1",
						[empty, harness, model],
					);
				await record("api", "gpt-6.2-sol");
				await app.reload();
				await delay(3000);
				const text = "Remember OSPREY on a changed record";
				let before: unknown;
				let after: unknown;
				const { model } = await app
					.startChatInAddedFolder(text, {
						source: "claude-code",
						noWait: true,
						picked: async () => {
							before = await shown(app);
							await record("codex", "gpt-6.1-terra");
							// The person comes back to the window: its chats are read again.
							for (let i = 0; i < 8; i++) {
								await app.c.eval(
									`document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus'))`,
									false,
								);
								await delay(1000);
							}
							after = await shown(app);
							console.log(
								`[e2e] record changed: ${JSON.stringify({ before, after, path: await app.path(), empty })}`,
							);
						},
					})
					.catch(async (error: unknown) => {
						throw new Error(
							`${error instanceof Error ? error.message : error}; the composer: ${JSON.stringify(await shown(app))}`,
						);
					});
				expect(
					after,
					"the place and the model after its record changed",
				).toEqual(before);
				await expect
					.poll(() => app.model.requestsFor(text).length, { timeout: 30_000 })
					.toBe(1);
				expect(await app.composerModel()).toBe(model);
				expect(await onTheServer(server, text)).toBe(0);
			} finally {
				await undo?.();
				await server.close();
			}
		},
		{ repos: ["osprey-app"], claudeCode: true, codexCli: true },
	));

/** The page's own switch of the open chat's harness, as any late answer about the account makes it. */
const PAGE_GOES_TO_THE_PLAN = `(() => {
	const box = document.querySelector('textarea');
	let at = box[Object.keys(box).find((key) => key.startsWith('__reactFiber'))];
	while (at && !(at.memoizedProps?.session && at.memoizedProps?.onHarnessIdChange)) at = at.return;
	at.memoizedProps.onHarnessIdChange('codex');
	return at.memoizedProps.harnessId;
})()`;

test("a new chat picked for this computer stays there whatever moves the page to the ChatGPT plan, and is not sent once this computer lost its model", () =>
	journey(
		context,
		"new-chat-place-stop",
		async (app) => {
			const server = await serverOf(context);
			let undo: (() => Promise<void>) | undefined;
			try {
				const cloud = await cloudChatsOn(
					server,
					RECORDS["a ChatGPT plan"],
					context,
				);
				// The account's GitHub, as the server records it: without one a cloud
				// send is refused for that reason, and nothing here could go wrong.
				const { rows } = await server.client.query<{ user_id: string }>(
					`insert into github_connection(user_id,github_user_id,encrypted_credentials)
					 select user_id,'e2e','e2e' from agent_session where id=$1
					 on conflict(user_id) do nothing returning user_id`,
					[cloud.cloudChat],
				);
				undo = async () => {
					for (const row of rows)
						await server.client.query(
							"delete from github_connection where user_id=$1",
							[row.user_id],
						);
					await cloud.undo();
				};
				await readyToMove(app, server, "osprey-app");
				await app.reload();
				await app.openThread(cloud.cloudChat);
				const text = "Remember OSPREY with the page on the plan";
				let picked: unknown;
				await app.startChatInAddedFolder(text, {
					source: "claude-code",
					noWait: true,
					picked: async () => {
						await delay(3000);
						picked = await shown(app);
						await app.c.eval(PAGE_GOES_TO_THE_PLAN, false);
						await delay(2000);
						expect(await shown(app), "the place and the model").toEqual(picked);
					},
				});
				await expect
					.poll(() => app.model.requestsFor(text).length, { timeout: 30_000 })
					.toBe(1);
				expect(await onTheServer(server, text)).toBe(0);

				// The model's key leaves this computer after the pick: nothing is sent.
				const stopped = "This one must not leave";
				await app.startChatInAddedFolder(stopped, {
					source: "anthropic",
					raw: true,
					picked: async () => {
						await delay(2000);
						await app.c.eval(
							`window.ytimesyDesktop.local.setModelKey('anthropic', null)`,
						);
						await delay(3000);
						console.log(`[e2e] key gone: ${JSON.stringify(await shown(app))}`);
						await app.c.eval(PAGE_GOES_TO_THE_PLAN, false);
						// The chat's branch, so a cloud send has nothing to ask GitHub.
						await server.client.query(
							"update agent_session set working_branch='ytimesy/e2e', selected_branch='ytimesy/e2e' where id=$1",
							[(await app.path()).split("/thread/")[1]],
						);
						await delay(1000);
					},
				});
				await delay(4000);
				const end = await shown(app);
				console.log(
					`[e2e] stopped: ${JSON.stringify({ ...end, box: await app.composerText(), server: await onTheServer(server, stopped), notes: await app.c.eval("[...document.querySelectorAll('.session-attachment-error')].map(e => e.textContent)", false) })}`,
				);
				expect.soft(await app.composerText(), "the text stays").toBe(stopped);
				expect(app.model.requestsFor(stopped)).toEqual([]);
				expect(await onTheServer(server, stopped), "on the server").toBe(0);
				expect(end.place, "the place the person chose").toBe("This computer");
				expect(end.model, "never a cloud model by itself").not.toMatch(/GPT/);
			} finally {
				await undo?.();
				await server.close();
			}
		},
		{ repos: ["osprey-app"], claudeCode: true, codexCli: true },
	));
