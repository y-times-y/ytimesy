import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { WebPage } from "../web";

const context = inject("e2e");

// Moving a chat both ways (docs/local-execution.md, docs/design/local-only-chats.md 4.6):
//   - Cloud to this computer: the chat's pushed branch arrives in a worktree
//     here, the next turn runs here on this computer's model, history is kept,
//     the toggle and the row say This computer.
//   - Work that is not pushed never moves silently: the person is told what
//     would not come across, and nothing changes.
//   - This computer to the cloud: the agent's move_to_cloud plan, the person's
//     yes, the chat is the cloud's with its history, the toggle and the row say
//     Cloud, the next send is a cloud turn. The local stack has no cloud
//     machine, so a cloud turn is queued for the cloud and never executed
//     here: execution in the cloud is NOT covered by these journeys.
//   - The computer off during a move: a plain message, nothing stuck.

/** The seeded person's repository project (scripts/rehearsal/seed.ts). */
const REPOSITORY = "y-times-y/ytimesy";
const GITHUB_URL = `https://github.com/${REPOSITORY}.git`;
const ACTIVE = `document.querySelector('[data-kind=chat-place] [role=radio][aria-checked=true]')?.getAttribute('data-option') ?? ''`;
const ALERT = `document.querySelector('[data-kind=chat-place] [role=alert]')?.textContent?.trim() ?? ''`;

async function sql<T = Record<string, unknown>>(
	text: string,
	params: unknown[] = [],
) {
	const client = new pg.Client({ connectionString: context.databaseUrl });
	client.on("error", () => undefined);
	await client.connect();
	try {
		return (await client.query(text, params)).rows as T[];
	} finally {
		await client.end().catch(() => undefined);
	}
}

const gitEnv = (home: string) => ({
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "E2E",
	GIT_AUTHOR_EMAIL: "e2e@example.com",
	GIT_COMMITTER_NAME: "E2E",
	GIT_COMMITTER_EMAIL: "e2e@example.com",
});
function git(app: Desktop, cwd: string, ...args: string[]) {
	return execFileSync("git", args, {
		cwd,
		env: gitEnv(app.home),
		encoding: "utf8",
	}).trim();
}

/**
 * The project folder's "GitHub" remote is a bare folder of this journey
 * (url.<bare>.insteadOf), holding main and, when given, the cloud chat's
 * branch with one commit of the cloud's work on it.
 */
function remoteFor(app: Desktop, repo: string, cloudBranch?: string) {
	const bare = join(app.dir, "remote.git");
	mkdirSync(bare, { recursive: true });
	git(app, bare, "init", "--quiet", "--bare", "-b", "main");
	git(app, repo, "remote", "add", "origin", GITHUB_URL);
	git(app, repo, "config", `url.${bare}.insteadOf`, GITHUB_URL);
	git(app, repo, "push", "--quiet", "origin", "main");
	if (cloudBranch) {
		const cloud = join(app.dir, "cloud-machine");
		git(app, app.dir, "clone", "--quiet", bare, cloud);
		git(app, cloud, "checkout", "--quiet", "-b", cloudBranch);
		writeFileSync(join(cloud, "CLOUD.md"), "Work done in the cloud\n");
		git(app, cloud, "add", ".");
		git(app, cloud, "commit", "--quiet", "-m", "Cloud work");
		git(app, cloud, "push", "--quiet", "origin", cloudBranch);
	}
	return bare;
}

/**
 * A cloud chat of the seeded repository project with a few turns (a copy of a
 * seeded thread under a new id and title), on `branch`, idle.
 */
async function cloudChat(title: string, branch: string) {
	const [seed] = await sql<{ id: string }>(
		"select id::text from agent_session where title='Thread 1' and parent_session_id is null limit 1",
	);
	if (!seed) throw new Error("No seeded cloud thread");
	const id = randomUUID();
	await sql(
		`insert into agent_session
		 select (jsonb_populate_record(null::agent_session, to_jsonb(s) || jsonb_build_object(
		   'id', $2::text, 'title', $3::text, 'working_branch', $4::text, 'selected_branch', $4::text,
		   'execution_place', 'cloud', 'device_id', null, 'thread_number', null, 'device_folder', null, 'turn_status', 'idle',
		   'created_at', now(), 'updated_at', now()))).*
		 from agent_session s where s.id=$1`,
		[seed.id, id, title, branch],
	);
	await sql(
		`insert into agent_session_item(session_id,position,kind,item)
		 select $2::uuid,position,kind,item from agent_session_item where session_id=$1`,
		[seed.id, id],
	);
	const users = await sql<{ text: string }>(
		`select item->>'text' as text from agent_session_item
		 where session_id=$1 and kind='userMessage' order by position`,
		[id],
	);
	return { id, userMessages: users.map((row) => row.text).filter(Boolean) };
}

/** Clicks "This computer" in the place toggle (and this computer's folder, when it asks which). */
async function chooseThisComputer(app: Desktop, folderName: string) {
	await app.c.eval(
		`document.querySelector('[data-kind=chat-place] [data-option=device]')?.click()`,
		false,
	);
	await delay(500);
	await app.c.eval(
		`[...document.querySelectorAll('.chat-place-targets button')].find(b => b.textContent.includes('This computer') && b.textContent.includes(${JSON.stringify(folderName)}))?.click()`,
		false,
	);
}

async function waitFor(check: () => Promise<boolean>, ms: number) {
	const end = Date.now() + ms;
	while (Date.now() < end) {
		if (await check().catch(() => false)) return true;
		await delay(300);
	}
	return false;
}

const rowHasComputerMark = (app: Desktop, chatId: string) =>
	app.c.eval<boolean>(
		`Boolean(document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"] [data-meta=computer]'))`,
		false,
	);

test("cloud to this computer: the pushed branch arrives in a worktree here, the next turn runs on this computer's model, history kept, toggle and row say This computer", () =>
	journey(
		context,
		"move-cloud-to-mac",
		async (app) => {
			const repo = app.repos["move-app"] as string;
			const branch = `ytimesy/cloud-${randomUUID().slice(0, 8)}`;
			remoteFor(app, repo, branch);
			await app.addProjectFromFolder();
			const chat = await cloudChat("Cloud chat to move here", branch);
			await app.reload();
			await app.openThread(chat.id);
			expect(
				await app.c.eval<string>(ACTIVE, false),
				"the cloud chat's toggle before the move",
			).toBe("cloud");

			await chooseThisComputer(app, "move-app");
			const moved = await waitFor(
				async () => (await app.c.eval<string>(ACTIVE, false)) === "device",
				60_000,
			);
			const refusal = await app.c.eval<string>(ALERT, false);
			expect(
				{ moved, refusal },
				"the toggle says This computer, and nothing refused the move",
			).toEqual({ moved: true, refusal: "" });

			// The branch is in a worktree on this computer, with the cloud's work.
			const worktrees = git(app, repo, "worktree", "list", "--porcelain");
			const here = worktrees
				.split("\n\n")
				.find((block) => block.includes(`branch refs/heads/${branch}`));
			expect(here, `a worktree on ${branch}: ${worktrees}`).toBeTruthy();
			const path = here?.match(/^worktree (.+)$/m)?.[1] ?? "";
			expect(existsSync(join(path, "CLOUD.md"))).toBe(true);

			// The row says This computer too.
			await app.openSidebar();
			expect(
				await waitFor(() => rowHasComputerMark(app, chat.id), 20_000),
				"the row's computer mark",
			).toBe(true);

			// History is kept, and the next turn runs here on this computer's model.
			const next = "Continue the cloud work here";
			await app.send(next);
			await app.waitForReply(chat.id, next, 90_000);
			expect(app.model.requestsFor(next).length).toBeGreaterThan(0);
			const shown = await app.userMessages();
			expect(shown).toEqual(expect.arrayContaining(chat.userMessages));
			expect(shown).toContain(next);
			const [server] = await sql<{ execution_place: string }>(
				"select execution_place from agent_session where id=$1",
				[chat.id],
			);
			// A local-only person's chat leaves the server whole; otherwise its row says device.
			expect(server?.execution_place ?? "device").toBe("device");

			// The web says This computer as well.
			const web = await WebPage.open(context);
			try {
				const row = await web.row(chat.id, 30_000);
				expect(row?.marks ?? [], "the web row's marks").toContain("computer");
			} finally {
				await web.close();
			}
		},
		{ repos: ["move-app"] },
	));

test("cloud to this computer with work that is not pushed: the person is told plainly what would not come across, and nothing moves or is lost", () =>
	journey(
		context,
		"move-cloud-unpushed",
		async (app) => {
			const repo = app.repos["move-app"] as string;
			const branch = `ytimesy/cloud-${randomUUID().slice(0, 8)}`;
			remoteFor(app, repo, branch);
			await app.addProjectFromFolder();
			const chat = await cloudChat("Cloud chat with unpushed work", branch);
			// The cloud's last turn edited files and could not commit them: the
			// work is only on the cloud machine (api-turn.ts writes this notice).
			await sql(
				`insert into agent_session_item(session_id,position,kind,item)
				 select $1::uuid, coalesce(max(position),0)+1, 'notice',
				   jsonb_build_object('type','notice','id','n-unpushed','message','Changes stay in this chat but were not committed: the commit failed.')
				 from agent_session_item where session_id=$1`,
				[chat.id],
			);
			await app.reload();
			await app.openThread(chat.id);
			await chooseThisComputer(app, "move-app");
			const told = await waitFor(
				async () =>
					/not (pushed|committed)|would be lost|won.t come/i.test(
						await app.c.eval<string>(ALERT, false),
					),
				30_000,
			);
			const [server] = await sql<{ execution_place: string }>(
				"select execution_place from agent_session where id=$1",
				[chat.id],
			);
			expect(
				{
					told,
					alert: await app.c.eval<string>(ALERT, false),
					active: await app.c.eval<string>(ACTIVE, false),
					cloudChatKept: server?.execution_place ?? "deleted",
				},
				"a plain refusal; the chat stays in the cloud, whole",
			).toEqual({
				told: true,
				alert: expect.any(String),
				active: "cloud",
				cloudChatKept: "cloud",
			});
		},
		{ repos: ["move-app"] },
	));

/** The scripted agent: asked to move, it plans; told yes, it moves with the plan it got. */
function scriptMoveToCloud(app: Desktop) {
	const ASK = "please move this chat to the cloud";
	const YES = "yes, go ahead";
	app.model.script = (request) => {
		if (request.lastUser.includes(ASK) && !request.lastUser.includes(YES)) {
			if (request.toolsSince === 0)
				return { tool: { name: "move_to_cloud", input: { action: "plan" } } };
			if (request.toolsSince === 1)
				return {
					text: "PLAN-SHOWN: I would push this chat's branch and move its history. Go ahead?",
				};
		}
		if (request.lastUser.includes(YES)) {
			if (request.toolsSince === 0) {
				const planned = app.model.requests
					.map((entry) => entry.lastToolResult)
					.reverse()
					.find((result) => /planId/.test(result));
				const planId =
					planned?.match(/"planId"\s*:\s*"([^"]+)"/)?.[1] ??
					planned?.match(/planId\W+([\w-]+)/)?.[1] ??
					"";
				return {
					tool: { name: "move_to_cloud", input: { action: "move", planId } },
				};
			}
			if (request.toolsSince === 1)
				return { text: `MOVED: ${request.lastToolResult.slice(0, 300)}` };
		}
		return undefined;
	};
	return { ASK, YES };
}

/** The cloud answer a move needs (the person's training choice), as the move proofs set it. */
async function cloudAnswered() {
	const [user] = await sql<{ user_id: string }>(
		"select user_id from local_device order by created_at limit 1",
	);
	if (!user) throw new Error("No paired computer");
	const consent = await sql("select 1 from training_consent where user_id=$1", [
		user.user_id,
	]);
	if (!consent.length)
		await sql(
			`insert into training_consent(user_id,enabled,policy_version,source) values($1,false,'e2e','settings')`,
			[user.user_id],
		);
}

test("this computer to the cloud: the agent plans, the person says yes, the chat is the cloud's with its history, toggle and row say Cloud, the next send is a cloud turn", () =>
	journey(
		context,
		"move-mac-to-cloud",
		async (app) => {
			const repo = app.repos["move-app"] as string;
			await cloudAnswered();
			await app.addProjectFromFolder();
			const first = "Hello from this computer";
			// A new chat's first address can be replaced while it opens: the chat
			// is the one the page shows once its reply is in.
			await app.startChat(first).catch(() => undefined);
			const end = Date.now() + 60_000;
			while (
				!(await app.history()).some((m) => m.text.includes(`Echo: ${first}`))
			)
				if (Date.now() > end) throw new Error("no reply to the first message");
				else await delay(500);
			const chatId = (await app.path()).split("/thread/")[1] ?? "";
			await app.waitForState(chatId, "idle", 60_000);
			// The project's GitHub remote (a bare folder here), which the move pushes to.
			remoteFor(app, repo);
			const { ASK, YES } = scriptMoveToCloud(app);
			await app.send(ASK);
			expect(
				await waitFor(
					() =>
						app.c.eval<boolean>(
							`document.body.innerText.includes('PLAN-SHOWN')`,
							false,
						),
					60_000,
				),
				"the agent's plan shows in the chat",
			).toBe(true);
			await app.waitForState(chatId, "idle", 60_000);
			await app.send(YES);
			const done = await waitFor(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes('MOVED:')`,
						false,
					),
				120_000,
			);
			const said = await app.c.eval<string>(
				`[...document.querySelectorAll('[data-role=assistant]')].map(e => e.innerText).join(' | ').slice(-600)`,
				false,
			);
			expect(done, `the move's answer: ${said}`).toBe(true);
			const [server] = await sql<{
				execution_place: string;
				device_id: string | null;
				items: number;
			}>(
				`select execution_place, device_id::text,
				   (select count(*)::int from agent_session_item i where i.session_id=s.id) as items
				 from agent_session s where id=$1`,
				[chatId],
			);
			expect(server, `the chat on the server after the move (${said})`).toEqual(
				{
					execution_place: "cloud",
					device_id: null,
					items: expect.any(Number),
				},
			);
			expect(server?.items, "its history on the server").toBeGreaterThan(0);
			expect(
				git(app, join(app.dir, "remote.git"), "branch", "--list", "ytimesy/*"),
				"the chat's branch pushed",
			).not.toBe("");

			// The toggle and the row say Cloud.
			expect(
				await waitFor(
					async () => (await app.c.eval<string>(ACTIVE, false)) === "cloud",
					30_000,
				),
				"the toggle says Cloud",
			).toBe(true);
			await app.openSidebar();
			expect(
				await waitFor(
					async () => !(await rowHasComputerMark(app, chatId)),
					20_000,
				),
				"the row has no computer mark",
			).toBe(true);
			expect(await app.userMessages()).toEqual(
				expect.arrayContaining([first, ASK, YES]),
			);

			// The next send is a turn for the cloud, never for this computer.
			const next = "Next, in the cloud";
			await app.send(next);
			const queued = await waitFor(
				async () =>
					(
						await sql(
							"select 1 from api_turn where session_id=$1 and created_at > now() - interval '2 minutes' and executor <> 'device'",
							[chatId],
						)
					).length > 0,
				30_000,
			);
			expect(queued, "a cloud turn is queued").toBe(true);
			expect(
				app.model.requestsFor(next),
				"this computer's model never got it",
			).toEqual([]);
		},
		{ repos: ["move-app"] },
	));

test("the computer off during a move: the web says so plainly and the chat is not stuck", () =>
	journey(
		context,
		"move-mac-off",
		async (app) => {
			const repo = app.repos["move-app"] as string;
			const branch = `ytimesy/cloud-${randomUUID().slice(0, 8)}`;
			remoteFor(app, repo, branch);
			await app.addProjectFromFolder();
			const chat = await cloudChat("Cloud chat, computer off", branch);
			// The computer goes off: the app quits, and the server last saw it long ago.
			await app.whileClosed(async () => {
				await sql(
					"update local_device set last_seen_at=now()-interval '1 hour', hub_connected=false",
				);
				const web = await WebPage.open(context);
				try {
					await web.openThread(chat.id);
					await web.page.click("[data-kind=chat-place] [data-option=device]", {
						timeout: 20_000,
					});
					await delay(500);
					const target = web.page.locator(".chat-place-targets button").first();
					if (await target.count()) await target.click();
					const message = await web.page
						.locator(
							"[data-kind=chat-place] [role=alert], [data-kind=chat-place] [data-option=device][data-disabled=true]",
						)
						.first()
						.evaluate(
							(element) =>
								element.getAttribute("title") || element.textContent || "",
						)
						.catch(() => "");
					expect(message, "a plain reason the move cannot happen").toMatch(
						/offline|open ytimesy|not (running|on)|turned off|computer/i,
					);
					await delay(15_000);
					const busy = await web.page
						.locator("[data-kind=chat-place] [role=radiogroup]")
						.getAttribute("aria-busy");
					expect(busy, "not stuck moving").not.toBe("true");
					const [server] = await sql<{ execution_place: string }>(
						"select execution_place from agent_session where id=$1",
						[chat.id],
					);
					expect(server?.execution_place, "still in the cloud").toBe("cloud");
				} finally {
					await web.close();
				}
			});
			// Back on: the app opens the chat, still in the cloud, nothing stuck.
			await app.openThread(chat.id);
			expect(await app.c.eval<string>(ACTIVE, false)).toBe("cloud");
			expect(await app.c.eval<string>(ALERT, false)).toBe("");
			expect(readFileSync(join(repo, "README.md"), "utf8")).toContain(
				"move-app",
			);
		},
		{ repos: ["move-app"] },
	));
