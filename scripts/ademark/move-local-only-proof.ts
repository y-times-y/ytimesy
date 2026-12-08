// Real-Electron proof of Move to cloud for a LOCAL-ONLY chat (docs/design/local-only-chats.md,
// phase 5): the chat has NO server record; the move CREATES the cloud chat. Hidden window, own
// ports and database, scripted model; never your real data.
//
//   node --import tsx scripts/ademark/move-local-only-proof.ts --out <dir> [--port 48790]
//
// Needs stack.ts running in the same --out WITH `--local-first --local-only` (the real edge and
// database), and ADEMARK_APP / ADEMARK_APP_DIR for the unpackaged app. Page screenshots only (CDP).
//   A. a chat made on this computer has no agent_session row; the person chooses Cloud; the agent
//      plans; nothing is on the server or the remote before "yes";
//   B. after "yes" the SAME chat id exists in the cloud with its history, on the project's
//      branch pushed to the remote with only the approved file, the secret by NAME to the
//      project, the model never saw a value; this computer's copy is a snapshot (not listed
//      as a local chat twice); the page opens it from the server;
//   C. a chat whose push fails leaves nothing on the server and stays local;
//   D. with the account's cloud answer missing the server refuses at the first history piece and
//      nothing is staged or created.
// Every step is bounded; the whole run ends in 9 minutes.
import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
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
		port: { type: "string", default: "48790" },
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
const work = join(out, "move-lo");
const home = join(work, "home");
const repo = join(work, "code", "app");
const repoBad = join(work, "code", "app-bad-remote");
const repoNoConsent = join(work, "code", "app-no-consent");
const bare = join(work, "remote.git");
const profile = join(work, "profile");
const shots = join(work, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const ANSWER = "Hello there, friend.";
const PLAN_SHOWN = "PROOF-PLAN-SHOWN";
const MOVED = "PROOF-MOVED";
const SECRET_VALUE = "proof-secret-value-98765";
const MODEL_ROUTE = "local/anthropic/claude-sonnet-5-5";

const results: Record<string, unknown> = {};
const launched: Launched[] = [];
const overall = setTimeout(() => {
	console.error("[proof] overall timeout (9 minutes)");
	results.timedOut = true;
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(2);
}, 540_000);
overall.unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		console.error(`[proof] ${event}:`, error);
		results.crashed = String(error).slice(0, 300);
		console.log(JSON.stringify(results, null, 1));
		for (const app of launched) app.kill();
		process.exit(1);
	});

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

// ---- the fixtures: repositories whose "GitHub" remote is a bare folder ---------------
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, repoBad, repoNoConsent, bare, home, shots])
	mkdirSync(dir, { recursive: true });
writeFileSync(join(home, ".gitconfig"), "");
git(bare, "init", "--quiet", "--bare", "-b", "main");
function fixture(folder: string, remote: string, works: boolean) {
	git(folder, "init", "--quiet", "-b", "main");
	writeFileSync(join(folder, "README.md"), "# proof app\n");
	git(folder, "add", ".");
	git(folder, "commit", "--quiet", "-m", "first");
	git(folder, "remote", "add", "origin", `https://github.com/${remote}.git`);
	// A working remote is the bare folder; a broken one points at a folder that is not there.
	git(
		folder,
		"config",
		`url.${works ? bare : join(work, "missing-remote.git")}.insteadOf`,
		`https://github.com/${remote}.git`,
	);
	if (works) git(folder, "push", "--quiet", "origin", "main");
	writeFileSync(join(folder, "seed.csv"), "a,b\n1,2\n");
	writeFileSync(
		join(folder, "key.txt"),
		"-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
	);
	writeFileSync(
		join(folder, ".env"),
		`TOKEN=${SECRET_VALUE}\nOTHER_KEY=other-value-1234\n`,
	);
}
fixture(repo, "acme/app", true);
// A link to a file outside the repository: never sent.
writeFileSync(join(home, "outside-secret.txt"), "outside bytes\n");
symlinkSync(join(home, "outside-secret.txt"), join(repo, "notes"));
fixture(repoBad, "acme/app", false);
fixture(repoNoConsent, "acme/app", true);

// The scripted model: ask to move -> plan; the user's answer -> move.
writeFileSync(
	join(out, "model-script.json"),
	JSON.stringify({
		"Move this chat to the cloud": [
			{ tool: "move_to_cloud", input: { action: "plan" } },
			{
				text: `${PLAN_SHOWN}: I would push the chat's branch, send seed.csv and the secret name TOKEN (name only), and move the history. Go ahead?`,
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

// ---- driving the page -----------------------------------------------------------------
async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(80);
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
		await press(c, { key: "Enter", code: "Enter", vk: 13 });
		if (await waitFor(c, shown, 3000)) return true;
	}
	return false;
}
async function waitIdle(c: Cdp, chatId: string) {
	for (let i = 0; i < 600; i++) {
		const state = await c
			.eval<string>(
				`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
			)
			.catch(() => "error");
		if (state === "idle") return true;
		await delay(100);
	}
	return false;
}
async function shot(c: Cdp, name: string) {
	const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(shots, `${name}.png`), Buffer.from(data, "base64"));
}
/** The last tool result the model was shown (what the move told the agent), from the model server log. */
function lastToolResult() {
	const lines = readFileSync(join(out, "model-requests.jsonl"), "utf8")
		.split("\n")
		.filter(Boolean);
	for (let i = lines.length - 1; i >= 0; i--) {
		try {
			const body = JSON.parse(JSON.parse(lines[i] as string).body) as {
				messages: { content: unknown }[];
			};
			let found = "";
			for (const message of body.messages)
				if (Array.isArray(message.content))
					for (const block of message.content as {
						type?: string;
						content?: unknown;
					}[])
						if (block.type === "tool_result")
							found =
								typeof block.content === "string"
									? block.content
									: JSON.stringify(block.content);
			if (found) return found.slice(0, 400);
		} catch {
			// a line that is not a request
		}
	}
	return "";
}
const bareBranches = () =>
	git(bare, "branch", "--list", "--format=%(refname:short)")
		.split("\n")
		.filter(Boolean);

const db = new pg.Client({ connectionString: stack.databaseUrl });
await db.connect();
const serverChat = async (id: string) =>
	(
		await db.query(
			`select execution_place, content_home, project_id::text, working_branch, title, turn_status,
			 (select count(*)::int from agent_session_item i where i.session_id=s.id) as items
			 from agent_session s where id=$1`,
			[id],
		)
	).rows[0] ?? null;
const staged = async () =>
	Number(
		(await db.query("select count(*)::text n from device_move_staging")).rows[0]
			?.n,
	);

async function attach(p: number) {
	const target = await pageTarget(p, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: stack.modelUrl,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_LOCAL_ONLY: "*",
			YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
			YTIMESY_DEV_AUTO_CONFIRM: "1",
			YTIMESY_DEV_HIDE_WINDOW: "1",
		},
	});
	launched.push(app);
	return app;
};

/** A new chat of this computer in `folder`, under that folder's local project (its first message answered). */
async function newLocalChat(c: Cdp, folder: string) {
	const local = await c.eval<{ id: string }>(
		`window.ytimesyDesktop.chats.addProject({ folder: ${JSON.stringify(folder)} })`,
	);
	const chatId = crypto.randomUUID();
	const sent = await c.eval(
		`window.ytimesyDesktop.chats.send(${JSON.stringify({
			chatId,
			newChat: { projectId: local.id, folder },
			text: "proof hello",
			modelId: MODEL_ROUTE,
			clientTurnId: crypto.randomUUID(),
			messageId: crypto.randomUUID(),
		})})`,
	);
	const idle = await waitIdle(c, chatId);
	return { chatId, sent, idle, localProjectId: local.id };
}
/** Opens the chat from the sidebar, asks the agent to move it, then answers the plan with yes. */
async function askThenYes(c: Cdp, chatId: string, tag: string) {
	const step: Record<string, unknown> = {};
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	step.rowShown = await waitFor(
		c,
		`document.querySelector('[data-chat-id="${chatId}"] .sidebar-chat')`,
		60_000,
	);
	await c.eval(
		`document.querySelector('[data-chat-id="${chatId}"] .sidebar-chat')?.click()`,
		false,
	);
	step.opened = await waitFor(
		c,
		`location.pathname.includes('${chatId}')`,
		20_000,
	);
	await waitFor(c, COMPOSER, 30_000);
	step.hasHistory = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)}) || document.body.innerText.includes('Echo')`,
		20_000,
	);
	await shot(c, `${tag}-0-opened`);
	step.askSent = await sendText(
		c,
		"Move this chat to the cloud. Show me the plan first: nothing is sent until I say yes.",
	);
	step.planShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(PLAN_SHOWN)})`,
		60_000,
	);
	await waitIdle(c, chatId);
	await shot(c, `${tag}-1-plan`);
	step.serverRowBeforeYes = await serverChat(chatId);
	step.stagedBeforeYes = await staged();
	step.remoteBranchesBeforeYes = bareBranches();
	step.yesSent = await sendText(c, "yes, go ahead");
	step.movedLineShown = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(MOVED)})`,
		90_000,
	);
	await waitIdle(c, chatId);
	await delay(1500);
	await shot(c, `${tag}-2-after-yes`);
	return step;
}

try {
	// ---- 0. profile: pair, key, folders ------------------------------------------------------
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
		saved.folders = [repo, repoBad, repoNoConsent];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}

	const app = start();
	const c = await attach(port);
	await waitFor(c, COMPOSER, 60_000);
	for (let i = 0; i < 120; i++) {
		const open = await c
			.eval<boolean>(
				`window.ytimesyDesktop.chats.list().then(r => r.available)`,
			)
			.catch(() => false);
		if (open) break;
		await delay(500);
	}
	results.gate = await c.eval(`window.ytimesyDesktop.chats.state()`);
	await delay(2500);

	// The account's project of the repository (the user this computer is paired to), and the
	// account's answer to the cloud question.
	const owner = (
		await db.query(
			`select user_id from local_device order by created_at limit 1`,
		)
	).rows[0];
	if (!owner) throw new Error("no computer is paired in the stack");
	const project = (
		await db.query(
			`select id::text, user_id from project where user_id=$1 order by created_at limit 1`,
			[owner.user_id],
		)
	).rows[0];
	if (!project)
		throw new Error("the paired user has no project to land the chat in");
	await db.query(`update project set full_name='acme/app' where id=$1`, [
		project.id,
	]);
	const consent = await db.query(
		"select 1 from training_consent where user_id=$1",
		[project.user_id],
	);
	if (!consent.rowCount)
		await db.query(
			`insert into training_consent(user_id,enabled,policy_version,source) values($1,false,'proof','settings')`,
			[project.user_id],
		);
	results.projectId = project.id;
	results.serverFolderProjects = Number(
		(
			await db.query(
				`select count(*)::text n from project where repository_id is null`,
			)
		).rows[0]?.n,
	);

	// ---- A + B: the move that works --------------------------------------------------------------
	await c.send("Page.navigate", { url: stack.origin });
	await waitFor(c, COMPOSER, 60_000);
	const a = await newLocalChat(c, repo);
	results.A_chatId = a.chatId;
	results.A_firstAnswered = a.idle;
	results.A_serverRowBeforeAnything = await serverChat(a.chatId);
	const flowA = await askThenYes(c, a.chatId, "A");
	results.A_flow = flowA;
	results.A_toolResult = lastToolResult();
	results.A_nothingBeforeYes =
		flowA.serverRowBeforeYes === null &&
		flowA.stagedBeforeYes === 0 &&
		!(flowA.remoteBranchesBeforeYes as string[]).some((b) =>
			b.startsWith("ytimesy/"),
		);
	const after = await serverChat(a.chatId);
	results.B_serverRowAfter = after;
	results.B_sameChatIdInCloud = Boolean(after);
	results.B_inCloudWithHistory =
		after?.execution_place === "cloud" &&
		after?.content_home === "account" &&
		after?.items > 0;
	results.B_projectIsTheRepositorys = after?.project_id === project.id;
	results.B_stagingEmpty = (await staged()) === 0;
	const chatBranch = `ytimesy/local-${a.chatId.slice(0, 8)}`;
	results.B_branchOnServerRow = after?.working_branch === chatBranch;
	const branches = bareBranches();
	results.B_branchesOnRemote = branches;
	results.B_chatBranchPushed = branches.includes(chatBranch);
	if (results.B_chatBranchPushed) {
		const files = git(bare, "ls-tree", "-r", "--name-only", chatBranch)
			.split("\n")
			.filter(Boolean);
		results.B_filesOnBranch = files;
		results.B_onlyApprovedFile =
			files.includes("seed.csv") &&
			!files.includes("key.txt") &&
			!files.includes(".env") &&
			!files.includes("notes");
	}
	const secrets = (
		await db.query(
			`select name from project_secret where project_id=$1 order by name`,
			[project.id],
		)
	).rows;
	results.B_secretNamesOnServer = secrets.map((r) => r.name);
	results.B_approvedSecretOnly =
		secrets.some((r) => r.name === "TOKEN") &&
		!secrets.some((r) => r.name === "OTHER_KEY");
	const requests = readFileSync(join(out, "model-requests.jsonl"), "utf8");
	results.B_modelNeverSawSecretValue = !requests.includes(SECRET_VALUE);
	const listed = await c.eval<{
		chats: { id: string; movedToCloud?: boolean; localOnly?: boolean }[];
	}>(`window.ytimesyDesktop.chats.list()`);
	const entry = listed.chats.find((x) => x.id === a.chatId);
	results.B_localCopyIsSnapshot =
		entry?.movedToCloud === true && entry?.localOnly !== true;
	await shot(c, "B-3-after-move");
	// Opened from the server now, with its history, and listed once.
	await c.send("Page.navigate", { url: `${stack.origin}/thread/${a.chatId}` });
	results.B_historyAfterMove = await waitFor(
		c,
		`document.body.innerText.includes(${JSON.stringify(ANSWER)})`,
		40_000,
	);
	await delay(2500);
	results.B_sidebarRowsForChat = await c.eval<number>(
		`document.querySelectorAll('[data-chat-id="${a.chatId}"]').length`,
		false,
	);
	await shot(c, "B-4-opened-from-server");

	// ---- C: a push that fails leaves nothing on the server -------------------------------------------
	const rowsBeforeC = Number(
		(await db.query("select count(*)::text n from agent_session")).rows[0].n,
	);
	const cc = await newLocalChat(c, repoBad);
	results.C_chatId = cc.chatId;
	const flowC = await askThenYes(c, cc.chatId, "C");
	results.C_flow = flowC;
	results.C_toolResult = lastToolResult();
	results.C_noServerRow = (await serverChat(cc.chatId)) === null;
	results.C_nothingStaged = (await staged()) === 0;
	results.C_agentSessionRowsUnchanged =
		Number(
			(await db.query("select count(*)::text n from agent_session")).rows[0].n,
		) === rowsBeforeC;
	const listedC = await c.eval<{
		chats: { id: string; movedToCloud?: boolean; localOnly?: boolean }[];
	}>(`window.ytimesyDesktop.chats.list()`);
	const entryC = listedC.chats.find((x) => x.id === cc.chatId);
	results.C_stillALocalChat =
		entryC?.movedToCloud !== true && entryC?.localOnly === true;
	results.C_failureLineShown = await waitFor(
		c,
		`document.body.innerText.includes('push did not work') || document.body.innerText.includes('stays on this computer')`,
		5_000,
	);
	await shot(c, "C-3-failed-push");

	// ---- D: the account has not answered the cloud question: the server refuses ---------------------
	await db.query("delete from training_consent where user_id=$1", [
		project.user_id,
	]);
	await db.query("delete from training_prompt_dismissal where user_id=$1", [
		project.user_id,
	]);
	const d = await newLocalChat(c, repoNoConsent);
	results.D_chatId = d.chatId;
	const flowD = await askThenYes(c, d.chatId, "D");
	results.D_flow = flowD;
	results.D_toolResult = lastToolResult();
	results.D_noServerRow = (await serverChat(d.chatId)) === null;
	results.D_nothingStaged = (await staged()) === 0;
	results.D_refusalShown = await waitFor(
		c,
		`document.body.innerText.includes('Choose whether ytimesy may keep this chat in the cloud')`,
		5_000,
	);
	await shot(c, "D-3-no-consent");

	// ---- the steps the server saw (no secret value, no content beyond the moves) -----------------------
	const log = existsSync(join(out, "edge-requests.jsonl"))
		? readFileSync(join(out, "edge-requests.jsonl"), "utf8")
		: "";
	results.edgeMoveRequests = log
		.split("\n")
		.filter((line) => line.includes("/device/move")).length;
	results.edgeLogHasNoSecretValue = !log.includes(SECRET_VALUE);
	await app.quit();
} finally {
	await db.end().catch(() => undefined);
	for (const app of launched) app.kill();
	if (existsSync(join(out, "model-script.json")))
		rmSync(join(out, "model-script.json"));
}
console.log(JSON.stringify(results, null, 2));
writeFileSync(join(work, "results.json"), JSON.stringify(results, null, 2));
