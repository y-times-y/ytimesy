// Real-Electron proof of the agent-driven Move to cloud (docs/design/
// local-first-chats.md, phase 5), hidden window, own ports, scripted model:
//   1. a chat runs on this computer (local-first on);
//   2. the user asks in the chat to move it; the model calls move_to_cloud
//      (plan) and asks in the chat; nothing has left the computer;
//   3. the user answers in the chat; the model calls move_to_cloud (move);
//      (the server's local-first flag is ON: the chat is content-free there,
//      content_home='device', and refuses any item until the move);
//   4. the SAME chat id is in the cloud with its history, on the project's
//      branch pushed to the remote, the approved file and secret sent, the
//      refused ones not, and this computer's copy is a snapshot.
//
//   node --import tsx scripts/ademark/move-to-cloud.ts --out <dir> [--port 48700]
//
// Needs stack.ts running in the same --out, and ADEMARK_APP / ADEMARK_APP_DIR
// for the unpackaged app. It kills only what it started. Screenshots are CDP.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, type Launched, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "48760" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
	databaseUrl: string;
};
const port = Number(values.port);
const work = join(out, "toggle");
const home = join(work, "home");
const repo = join(work, "code", "app");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;
const ANSWER = "Hello there, friend.";
const PLAN_SHOWN = "PROOF-PLAN-SHOWN";
const MOVED = "PROOF-MOVED";
const SECRET_VALUE = "proof-secret-value-98765";

const results: Record<string, unknown> = {};
const gitEnv = {
	...process.env,
	HOME: home,
	GIT_CONFIG_GLOBAL: join(home, ".gitconfig"),
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();

// ---- the fixture: a repository whose "GitHub" remote is a bare folder ----------
rmSync(work, { recursive: true, force: true });
mkdirSync(repo, { recursive: true });
mkdirSync(bare, { recursive: true });
mkdirSync(home, { recursive: true });
mkdirSync(shots, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(bare, "init", "--quiet", "--bare", "-b", "main");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# proof app\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");
git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
git(repo, "config", `url.${bare}.insteadOf`, "https://github.com/acme/app.git");
git(repo, "push", "--quiet", "origin", "main");
// Files the commit does not hold: one fine, one with key material, and the secrets.
writeFileSync(join(repo, "seed.csv"), "a,b\n1,2\n");
writeFileSync(
	join(repo, "key.txt"),
	"-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
);
// A link to a file outside the repository (a key in the home folder): never sent.
writeFileSync(
	join(home, "outside-secret.txt"),
	"outside bytes, no key pattern\n",
);
symlinkSync(join(home, "outside-secret.txt"), join(repo, "notes"));
writeFileSync(
	join(repo, ".env"),
	`TOKEN=${SECRET_VALUE}\nOTHER_KEY=other-value-1234\n`,
);

// The scripted model: ask to move -> plan; the user's answer -> move.
writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify({
		"Move this chat to the cloud": [
			{ tool: "move_to_cloud", input: { action: "plan" } },
			{
				text: `${PLAN_SHOWN}: I would push the chat's branch, send seed.csv and the secret names TOKEN and OTHER_KEY (names only), and move the history. Go ahead?`,
			},
		],
		"yes, go ahead": [
			{
				tool: "move_to_cloud",
				input: {
					action: "move",
					planId: "$PLAN_ID",
					includeFiles: ["seed.csv"],
					secrets: ["TOKEN"],
				},
			},
			{ text: `${MOVED}: the chat now runs in the cloud.` },
		],
	}),
);
writeFileSync(join(out, "model-delay-ms"), "0");

// ---- driving the page --------------------------------------------------------
async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(50);
	}
}
async function press(
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
}
const enter = async (c: Cdp) => {
	await c.eval(`${COMPOSER}?.focus()`, false);
	await press(c, { key: "Enter", code: "Enter", vk: 13 });
};
async function clickText(c: Cdp, selector: string, needle: string) {
	return c.eval<boolean>(
		`(() => { const el = [...document.querySelectorAll(${JSON.stringify(selector)})].find(e => (e.textContent||'').trim().includes(${JSON.stringify(needle)})); if (!el) return false; el.click(); return true; })()`,
		false,
	);
}
async function chooseLocal(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await c.eval(
		`document.querySelector('[data-kind=where-it-runs] button').click()`,
		false,
	);
	await waitFor(
		c,
		`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
	);
	await clickText(c, "[role=option]", "This computer");
	await waitFor(c, `document.querySelector('#session-harness-select')`);
	await c.eval(
		`document.querySelector('#session-harness-select').click()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`document.querySelector('[data-local-source] [data-model-option]').click()`,
		false,
	);
	await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
}
async function sendText(c: Cdp, message: string) {
	const shown = `document.body.innerText.includes(${JSON.stringify(message)})`;
	for (let attempt = 0; attempt < 6; attempt++) {
		await waitFor(c, COMPOSER, 15_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message) {
			await c.eval(`${COMPOSER}.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			if ((await c.eval<string>(`${COMPOSER}.value`, false)) !== message)
				continue;
		}
		await enter(c);
		if (await waitFor(c, shown, 3000)) return;
	}
}
async function waitIdle(c: Cdp, chatId: string) {
	for (let i = 0; i < 1200; i++) {
		const state = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
			)
			.catch(() => "error");
		if (state === "idle") return;
		await delay(50);
	}
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
const bareBranches = () =>
	git(bare, "branch", "--list", "--format=%(refname:short)").split("\n");

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const chatRow = async (id: string) =>
	(
		await db.query(
			`select execution_place, content_home, device_id::text, device_folder, project_id::text, working_branch, selected_branch, turn_status,
			 (select count(*)::int from agent_session_item i where i.session_id=s.id) as items
			 from agent_session s where id=$1`,
			[id],
		)
	).rows[0];

// ---- profile: pair, key, folder; then run ---------------------------------------
async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const launched: Launched[] = [];
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};
try {
	{
		const app = start();
		const c = await attach(port);
		await c.send("Network.setCookie", {
			name: "better-auth.session_token",
			value: stack.cookie,
			url: stack.origin,
			httpOnly: true,
			expires: Math.floor(Date.now() / 1000) + 86400,
		});
		await c.send("Page.navigate", { url: stack.origin });
		await waitFor(c, `document.body.innerText.includes('Continue')`, 60_000);
		await c
			.eval(
				`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click(); })()`,
				false,
			)
			.catch(() => undefined);
		for (let i = 0; ; i++) {
			const st = await c
				.eval<{ paired: boolean }>(`window.ytimesyDesktop.local.status()`)
				.catch(() => ({ paired: false }));
			if (st.paired) break;
			if (i > 120) throw new Error("the app never paired itself");
			await delay(500);
		}
		await c.eval(
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-proof-key')`,
		);
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	const app = start();
	const c = await attach(port);
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}

	// 1. A chat on this computer.
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		60_000,
	);
	await delay(1500);
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
	await chooseLocal(c);
	await c.eval(`${COMPOSER}.focus()`, false);
	await c.send("Input.insertText", { text: "proof hello" });
	for (let i = 0; i < 3; i++) {
		await delay(400);
		await enter(c);
		if (
			await waitFor(
				c,
				`!document.querySelector('textarea[placeholder^="What would you like"]')`,
				6000,
			)
		)
			break;
	}
	await waitFor(c, `location.href.includes('/thread/')`, 60_000);
	results.firstAnswerShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		60_000,
	);
	const url = await c.eval<string>("location.href", false);
	const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
	results.chatId = chatId;
	await waitIdle(c, chatId);
	const before = await chatRow(chatId);
	results.beforeMove = before;
	results.serverFlagOnChatContentFree =
		before?.content_home === "device" && before?.items === 0;
	const othersBefore = (
		await db.query(
			`select count(*)::int as n from agent_session_item where session_id<>$1`,
			[chatId],
		)
	).rows[0]?.n;
	const otherDeviceChats = await db.query(
		`select id from agent_session where content_home='device' and id<>$1`,
		[chatId],
	);
	// Something the agent did, so the chat's branch has work in it.
	// (The scripted model only talks; the worktree holds the chat's branch.)

	// 2. The person chooses Cloud on the toggle (the chat's project has its repository).
	await db.query(`update project set full_name = 'acme/app' where id = $1`, [
		before?.project_id,
	]);
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
	await waitFor(c, COMPOSER, 60_000);
	await waitFor(
		c,
		`document.querySelector('[data-kind=chat-place] [role=radio]')`,
		60_000,
	);
	results.toggleBefore = await c.eval<string>(
		`document.querySelector('[data-kind=chat-place]')?.innerText ?? 'none'`,
		false,
	);
	await c.eval(
		`[...document.querySelectorAll('[data-kind=chat-place] [role=radio]')].find(r=>r.textContent.includes('Cloud'))?.click()`,
		false,
	);
	results.askedLineShown = await waitFor(
		c,
		`document.body.innerText.includes('Asked the agent to move this chat')`,
		15_000,
	);
	results.askMessageInChat = await waitFor(
		c,
		`document.body.innerText.includes('Show me the plan first')`,
		30_000,
	);
	results.planShownInChat = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(PLAN_SHOWN)})`,
		60_000,
	);
	await waitIdle(c, chatId);
	await shot(c, "0-cloud-chosen");
	results.toggleStillThisComputerBeforeYes = await c.eval<string>(
		`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent ?? 'none'`,
		false,
	);
	const planned0 = await chatRow(chatId);
	results.afterChoosingCloud = planned0;
	results.nothingPushedBeforeYes = !bareBranches().some((b) =>
		b.startsWith("ytimesy/"),
	);
	results.stillOnComputerBeforeYes =
		planned0?.execution_place === "device" &&
		planned0?.content_home === "device";
	await waitIdle(c, chatId);
	await shot(c, "1-plan-asked-in-chat");
	const planned = await chatRow(chatId);
	results.afterPlan = planned;
	results.nothingPushedAfterPlan = !bareBranches().some((b) =>
		b.startsWith("ytimesy/"),
	);
	// The plan lives in the runner's memory: no file the agent's shell could write.
	results.noPlanFileOnDisk = !readdirSync(join(repo, ".git")).some((name) =>
		name.includes("move-plan"),
	);

	// 3. The user answers in the chat; the agent moves.
	await sendText(c, "yes, go ahead");
	results.movedShownInChat = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(MOVED)})`,
		90_000,
	);
	await waitIdle(c, chatId);
	await delay(1500);
	await shot(c, "2-moved-in-chat");

	// 4. What is true now.
	const after = await chatRow(chatId);
	results.afterMove = after;
	results.sameChatId = Boolean(after);
	results.placedInCloud =
		after?.execution_place === "cloud" && after?.device_id === null;
	results.sameProject = after?.project_id === before?.project_id;
	results.contentNowTheAccounts =
		after?.content_home === "account" && after?.device_folder === null;
	results.historyOnServer = after?.items > 0;
	results.otherChatsItemsUntouched =
		(
			await db.query(
				`select count(*)::int as n from agent_session_item where session_id<>$1`,
				[chatId],
			)
		).rows[0]?.n === othersBefore;
	results.otherDeviceChatsStillContentFree =
		(
			await db.query(
				`select count(*)::int as n from agent_session where content_home='device' and id<>$1`,
				[chatId],
			)
		).rows[0]?.n === otherDeviceChats.rowCount;
	// The page's placement toggle shows the new place without a reload.
	await waitFor(
		c,
		`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent?.includes('Cloud')`,
		20_000,
	);
	results.toggleAfterMove = await c.eval<string>(
		`document.querySelector('[data-kind=chat-place] [role=radio][data-active=true]')?.textContent ?? 'none'`,
		false,
	);
	await shot(c, "2b-toggle-after-move");
	const branches = bareBranches();
	results.branchesOnRemote = branches;
	const chatBranch = `ytimesy/local-${chatId.slice(0, 8)}`;
	results.chatBranchPushed = branches.includes(chatBranch);
	results.branchMatchesSession = after?.working_branch === chatBranch;
	if (results.chatBranchPushed) {
		const files = git(bare, "ls-tree", "-r", "--name-only", chatBranch).split(
			"\n",
		);
		results.filesOnBranch = files;
		results.approvedFileSent = files.includes("seed.csv");
		results.refusedFilesNotSent =
			!files.includes("key.txt") && !files.includes(".env");
		results.symlinkNotSent = !files.includes("notes");
	}
	const secrets = (
		await db.query(
			`select name, kind from project_secret where project_id=$1 order by name`,
			[after?.project_id],
		)
	).rows;
	results.secretNamesOnServer = secrets.map((r) => r.name);
	results.approvedSecretOnly =
		secrets.some((r) => r.name === "TOKEN") &&
		!secrets.some((r) => r.name === "OTHER_KEY");
	const listed = await c.eval<{ chats: { id: string; complete?: boolean }[] }>(
		`window.ytimesyDesktop.chats.list()`,
	);
	results.localCopyIsSnapshot =
		listed.chats.find((x) => x.id === chatId)?.complete === false;
	// The model was never shown a secret value.
	const requests = readFileSync(join(out, "model-requests.jsonl"), "utf8");
	results.modelNeverSawSecretValue = !requests.includes(SECRET_VALUE);

	// 5. The chat opens in the page from the server now, with its history.
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${chatId}` });
	results.historyAfterMove = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		40_000,
	);
	// The turn that called the move settles content-free (its own items were
	// never on the server): its closing text lives on the computer only.
	results.movedTurnTextOnServer = await c.eval<boolean>(
		`document.body.innerText.includes(${JSON.stringify(MOVED)})`,
		false,
	);
	await delay(1000);
	await shot(c, "3-chat-after-move");
	await app.quit();
} finally {
	await db.end().catch(() => undefined);
	for (const app of launched) app.kill();
	if (existsSync(join(out, "model-script.json")))
		rmSync(join(out, "model-script.json"));
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
