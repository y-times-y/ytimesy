import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	MOVED,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	type Server,
	serverOf,
	YES,
} from "../move";

const context = inject("e2e");
type GitHub = Awaited<ReturnType<typeof readyToMove>>;

const TOGGLE = `(document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.textContent ?? '').trim()`;
const page = <T>(app: Desktop, code: string) => app.c.eval<T>(code, false);
const shows = (app: Desktop, text: string) =>
	page<boolean>(
		app,
		`document.body.innerText.includes(${JSON.stringify(text)})`,
	);
const count = (app: Desktop, text: string) =>
	page<number>(
		app,
		`document.body.innerText.split(${JSON.stringify(text)}).length - 1`,
	);
const git = (cwd: string, ...args: string[]) =>
	execFileSync(
		"git",
		["-c", "user.name=t", "-c", "user.email=t@example.com", ...args],
		{ cwd, encoding: "utf8" },
	).trim();

/** The person moves the open chat to the cloud with the toggle, the plan and the Mac's question. */
async function up(app: Desktop, server: Server, chatId: string) {
	const asked = moveQuestions(app).length;
	const plans = await count(app, PLAN_SHOWN);
	await clickPlace(app, "Cloud");
	await eventually(
		async () => (await count(app, PLAN_SHOWN)) > plans,
		"the plan",
	);
	await app.waitForState(chatId, "idle");
	await app.send(YES);
	await eventually(
		() => moveQuestions(app).length > asked,
		"the Mac's question",
	);
	answerMove(app, true);
	await eventually(
		async () => (await server.chat(chatId))?.place === "cloud",
		"the chat in the cloud",
	);
	// The end of the moving turn follows it.
	await eventually(
		async () =>
			(await server.items(chatId)).filter((item) =>
				item.text?.includes(`${MOVED}:`),
			).length > 0,
		"its closing message in the cloud",
	);
	await eventually(
		async () => (await page<string>(app, TOGGLE)) === "Cloud",
		"the toggle on Cloud",
	);
	return moveQuestions(app).at(-1)?.branch as string;
}

/** A turn in the cloud, as the database and GitHub have it afterwards: what was said, and a pushed commit. */
async function workInCloud(
	app: Desktop,
	server: Server,
	chatId: string,
	branch: string,
	work: { ask: string; reply: string; file: string; text: string },
) {
	const items = [
		{ kind: "userMessage", id: `u-${work.file}`, text: work.ask },
		{
			kind: "agentMessage",
			id: `a-${work.file}`,
			text: work.reply,
			phase: "final_answer",
		},
	];
	for (const item of items)
		await server.client.query(
			`insert into agent_session_item(session_id,position,kind,item_id,starts_turn,item,rev)
			 select $1,(select max(position)+1 from agent_session_item where session_id=$1),$2,$3,$4,$5::jsonb,1`,
			[
				chatId,
				item.kind,
				item.id,
				item.kind === "userMessage",
				JSON.stringify(item),
			],
		);
	await server.client.query(
		"update agent_session set items_rev=items_rev+1 where id=$1",
		[chatId],
	);
	const clone = join(app.dir, `cloud-${work.file}`);
	git(app.dir, "clone", "-q", "-b", branch, join(app.dir, "remote.git"), clone);
	writeFileSync(join(clone, work.file), work.text);
	git(clone, "add", "-A");
	git(clone, "commit", "-qm", `cloud: ${work.file}`);
	git(clone, "push", "-q", "origin", branch);
}

/** The chat's own folder on this computer. */
function worktreeOf(app: Desktop, chatId: string) {
	const line = git(
		app.repos["move-app"] as string,
		"worktree",
		"list",
		"--porcelain",
	)
		.split("\n")
		.find(
			(row) => row.startsWith("worktree ") && row.includes(chatId.slice(0, 8)),
		);
	if (!line) throw new Error("The chat has no worktree");
	return line.slice("worktree ".length);
}

const row = async (server: Server, chatId: string) =>
	(
		await server.client.query<{
			execution_place: string;
			device_folder: string | null;
			archived: boolean;
		}>(
			"select execution_place,device_folder,archived_at is not null archived from agent_session where id=$1",
			[chatId],
		)
	).rows[0];

const texts = async (server: Server, chatId: string) =>
	(await server.items(chatId))
		.filter((item) => item.kind === "userMessage")
		.map((item) => item.text);

for (const [source, label, options] of [
	["claude-code", "Claude Code", { claudeCode: true }],
	["anthropic", "an API key", {}],
] as const)
	test(`a chat on ${label} goes to the cloud, comes back with what was said and committed there, and goes up again whole`, () =>
		journey(
			context,
			`way-back-${source}`,
			async (app) => {
				const server = await serverOf(context);
				try {
					const github: GitHub = await readyToMove(app, server, "move-app");
					app.model.script = movingModel;
					const first = "Say hello to the team";
					const { chatId } = await app.startChatInAddedFolder(first, {
						source,
					});
					await app.waitForReply(chatId, first);
					const branch = await up(app, server, chatId);
					expect(github.branches()).toContain(branch);

					const inCloud = "Write the changelog in the cloud";
					await workInCloud(app, server, chatId, branch, {
						ask: inCloud,
						reply: "CLOUD-REPLY the changelog is written",
						file: "CHANGELOG.md",
						text: "from the cloud\n",
					});
					// Something of the person's own, not committed, in the chat's folder.
					const folder = worktreeOf(app, chatId);
					writeFileSync(join(folder, "notes.txt"), "mine\n");
					await app.reload();
					await eventually(
						() => shows(app, "CLOUD-REPLY"),
						"the cloud's answer",
					);

					// It says before the click that a copy stays in the cloud.
					expect(
						await page<string>(
							app,
							"[...document.querySelectorAll('[data-kind=chat-place] [role=radio]')].find(e => e.textContent.trim() === 'This computer')?.title ?? ''",
						),
					).toBe("Move this chat to this computer. A copy stays in the cloud.");
					await clickPlace(app, "This computer");
					await eventually(
						async () => (await page<string>(app, TOGGLE)) === "This computer",
						"the toggle on This computer",
					).catch(async (error) => {
						throw new Error(
							`${error.message}; the page says ${JSON.stringify((await app.problems()).toasts)} ${await page<string>(app, "document.querySelector('[data-kind=chat-place]')?.innerText ?? ''")}`,
						);
					});

					// The cloud keeps its copy, in no list, and was told no folder.
					expect(await row(server, chatId)).toEqual({
						execution_place: "device",
						device_folder: "moved-to-computer",
						archived: true,
					});
					// Everything said in both places, and both sides' files.
					expect(await shows(app, first)).toBe(true);
					expect(await shows(app, "CLOUD-REPLY")).toBe(true);
					expect(readFileSync(join(folder, "CHANGELOG.md"), "utf8")).toBe(
						"from the cloud\n",
					);
					expect(readFileSync(join(folder, "notes.txt"), "utf8")).toBe(
						"mine\n",
					);
					expect(
						(await app.chats()).filter((chat) => chat.id === chatId),
					).toHaveLength(1);

					// It goes on here, and the model knows what was said in the cloud.
					await app.pickModel(0, source);
					const here = "Now add a readme";
					const asked = app.model.requests.length;
					await app.send(here);
					await app.waitForReply(chatId, here);
					const mine = app.model.requests
						.slice(asked)
						.find((request) => request.lastUser.includes(here));
					expect(mine?.allUserText, "what the model was given").toContain(
						inCloud,
					);
					// The cloud's copy did not grow: the chat runs here alone.
					expect(await texts(server, chatId)).not.toContain(here);

					// And up again: one chat, with everything from both places, in order.
					await up(app, server, chatId);
					expect(await row(server, chatId)).toEqual({
						execution_place: "cloud",
						device_folder: null,
						archived: false,
					});
					const said = await texts(server, chatId);
					const order = [first, inCloud, here].map((text) =>
						said.findIndex((one) => one?.includes(text)),
					);
					expect(order).toEqual([...order].sort((a, b) => a - b));
					expect(order).not.toContain(-1);
					expect((await app.problems()).pageErrors).toEqual([]);
				} finally {
					await server.close();
				}
			},
			{ repos: ["move-app"], ...options, env: moveQuestionEnv },
		));

test("a chat does not come back over uncommitted changes in its folder: it says so, and both sides stay as they were", () =>
	journey(
		context,
		"way-back-uncommitted",
		async (app) => {
			const server = await serverOf(context);
			try {
				await readyToMove(app, server, "move-app");
				app.model.script = movingModel;
				const first = "Say hello to the team";
				const { chatId } = await app.startChatInAddedFolder(first, {
					source: "anthropic",
				});
				await app.waitForReply(chatId, first);
				const branch = await up(app, server, chatId);
				await workInCloud(app, server, chatId, branch, {
					ask: "Write the plan",
					reply: "CLOUD-REPLY written",
					file: "PLAN.md",
					text: "the cloud's plan\n",
				});
				const folder = worktreeOf(app, chatId);
				writeFileSync(join(folder, "PLAN.md"), "my own plan\n");
				await app.reload();
				await clickPlace(app, "This computer");
				await eventually(
					() => shows(app, "uncommitted changes"),
					"the reason it stays",
				);
				expect(await page<string>(app, TOGGLE)).toBe("Cloud");
				expect(readFileSync(join(folder, "PLAN.md"), "utf8")).toBe(
					"my own plan\n",
				);
				expect(await row(server, chatId)).toEqual({
					execution_place: "cloud",
					device_folder: null,
					archived: false,
				});
				expect(existsSync(folder)).toBe(true);
			} finally {
				await server.close();
			}
		},
		{ repos: ["move-app"], env: moveQuestionEnv },
	));

test("the app stops in the middle of the way back: the chat is on one side the whole time, and the move finishes when the app starts again", () =>
	journey(
		context,
		"way-back-stopped",
		async (app) => {
			const server = await serverOf(context);
			const holder = await serverOf(context);
			try {
				await readyToMove(app, server, "move-app");
				app.model.script = movingModel;
				const first = "Say hello to the team";
				const { chatId } = await app.startChatInAddedFolder(first, {
					source: "anthropic",
				});
				await app.waitForReply(chatId, first);
				const branch = await up(app, server, chatId);
				await workInCloud(app, server, chatId, branch, {
					ask: "Write the changelog in the cloud",
					reply: "CLOUD-REPLY the changelog is written",
					file: "CHANGELOG.md",
					text: "from the cloud\n",
				});
				await app.reload();
				// The server cannot let the chat go while its row is held.
				await holder.client.query("begin");
				await holder.client.query(
					"select 1 from agent_session where id=$1 for update",
					[chatId],
				);
				await clickPlace(app, "This computer");
				const waiting = () =>
					server.client
						.query<{ pid: number }>(
							"select pid from pg_stat_activity where wait_event_type='Lock' and query like '%agent_session where id=%for update%'",
						)
						.then(({ rows }) => rows.map(({ pid }) => pid));
				await eventually(
					async () => (await waiting()).length > 0,
					"the last step waiting at the server",
				);
				expect((await server.chat(chatId))?.place).toBe("cloud");
				await app.whileClosed(async () => {
					// The step the stopped app asked for never happens.
					for (const pid of await waiting())
						await server.client.query("select pg_cancel_backend($1)", [pid]);
					await holder.client.query("rollback");
					expect((await server.chat(chatId))?.place).toBe("cloud");
				});
				await eventually(
					async () => (await server.chat(chatId))?.place === "device",
					"the move finished by itself",
				);
				await app.openThread(chatId);
				await eventually(
					async () => (await page<string>(app, TOGGLE)) === "This computer",
					"the toggle on This computer",
				);
				expect(
					(await app.chats()).filter((chat) => chat.id === chatId),
				).toHaveLength(1);
				expect(await shows(app, "CLOUD-REPLY")).toBe(true);
				await app.pickModel(0, "anthropic");
				await app.send("Now add a readme");
				await app.waitForReply(chatId, "Now add a readme");
			} finally {
				await holder.close();
				await server.close();
			}
		},
		{ repos: ["move-app"], env: moveQuestionEnv },
	));
