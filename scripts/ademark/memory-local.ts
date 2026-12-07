// Real-Electron, real-model proof of memory for chats on this computer
// (docs/local-execution.md, "Memory on this computer").
//
//   node --import tsx scripts/ademark/memory-local.ts --out <stack out dir> --work <setup work dir> \
//     --part e2e|attention [--port 49391] [--tag name]
//
// Needs the stack (stack.ts) and a prepared profile (e2e2/setup-app.ts), with the
// Codex CLI's login copied to <work>/home/.codex/auth.json (adopted with "Use it":
// the ChatGPT plan, GPT-6 Luna, no paid key; the token is never refreshed here).
//
// --part e2e: tell a local chat a project fact and a personal preference; read the
//   files and git commits; a FRESH chat on the same project answers from the fact;
//   the Memory page shows both; forget one; a secret is refused; then every row of
//   every table of the stack's database and its logs are scanned for the markers.
// --part attention: a memory of about 300 notes (and one over the budget); 20
//   questions whose answers are rules the question never names; one fresh chat per
//   question; how many answers are right with the index in the prompt vs the
//   keyword fallback (index over budget).
// Hidden app (YTIMESY_DEV_HIDE_WINDOW), own CDP port, page screenshots only.
import { execFileSync } from "node:child_process";
import {
	cpSync,
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import pg from "pg";
import { Cdp, launch, pageTarget } from "./lib";
import { distractors, memoryFixture, QUESTIONS } from "./memory-local-fixture";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		work: { type: "string" },
		port: { type: "string", default: "49391" },
		part: { type: "string", default: "e2e" },
		tag: { type: "string", default: "memory" },
		model: { type: "string", default: "luna" },
		batch: { type: "string", default: "3" },
		/** Stop the e2e part after the first chat (debugging). */
		"first-only": { type: "boolean", default: false },
		limit: { type: "string", default: "20" },
	},
});
if (!values.out || !values.work)
	throw new Error("--out and --work are required");
const out = resolve(values.out);
const work = resolve(values.work);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
	databaseUrl: string;
};
const profile = join(work, "profile");
const memoryDir = join(profile, "memory");
const project = "acme-app";
const port = Number(values.port);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

const authSource = join(process.env.HOME ?? "", ".codex", "auth.json");
const authTarget = join(work, "home", ".codex", "auth.json");
if (!existsSync(authTarget)) {
	mkdirSync(join(work, "home", ".codex"), { recursive: true });
	cpSync(authSource, authTarget);
}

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
const press = async (
	c: Cdp,
	o: { key: string; code: string; vk: number; modifiers?: number },
) => {
	for (const type of ["rawKeyDown", "keyUp"])
		await c.send("Input.dispatchKeyEvent", {
			type,
			key: o.key,
			code: o.code,
			windowsVirtualKeyCode: o.vk,
			modifiers: o.modifiers ?? 0,
		});
};
const shot = async (c: Cdp, name: string) => {
	const image = await c.send<{ data: string }>("Page.captureScreenshot", {
		format: "png",
	});
	writeFileSync(join(out, name), Buffer.from(image.data, "base64"));
};
const git = (...args: string[]) => {
	try {
		return execFileSync("git", args, {
			cwd: memoryDir,
			encoding: "utf8",
			env: { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null" },
		}).trim();
	} catch {
		return "";
	}
};
function readMemoryFiles() {
	const files: Record<string, string> = {};
	const walk = (dir: string, prefix: string) => {
		if (!existsSync(dir)) return;
		for (const entry of readdirSync(dir, { withFileTypes: true })) {
			if (entry.name.startsWith(".")) continue;
			const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
			if (entry.isDirectory()) walk(join(dir, entry.name), rel);
			else if (entry.name.endsWith(".md"))
				files[rel] = readFileSync(join(dir, entry.name), "utf8");
		}
	};
	walk(memoryDir, "");
	return files;
}

const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(work, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(work, "recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
	},
});
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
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
	await c
		.eval(`window.ytimesyDesktop.local.useLogin('codex-cli').then(() => true)`)
		.catch(() => false);
	await delay(20_000);
	await c.send("Page.reload");
	await delay(3000);
	await waitFor(c, COMPOSER, 60_000);
	await delay(2000);

	const itemsOf = (id: string) =>
		c
			.eval<string>(
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(id)} }).then(p => JSON.stringify((p.items || []).map(i => ({ kind: i.kind, tool: i.tool, name: i.name, input: i.input, text: String(i.text || i.message || i.output || '').slice(0, 800) }))))`,
			)
			.then((text) => JSON.parse(text) as Item[])
			.catch(() => [] as Item[]);
	type Item = {
		kind: string;
		tool?: string;
		name?: string;
		input?: unknown;
		text: string;
	};
	const idle = async (chatId: string, timeoutMs = 360_000) => {
		const end = Date.now() + timeoutMs;
		while (Date.now() < end) {
			const state = await c
				.eval<string>(
					`window.ytimesyDesktop.chats.list().then(r => (r.chats || []).find(x => x.id === ${JSON.stringify(chatId)})?.state ?? 'none')`,
				)
				.catch(() => "error");
			if (state === "idle") return true;
			await delay(500);
		}
		return false;
	};
	const send = async (text: string, first: boolean) => {
		await waitFor(c, COMPOSER, 30_000);
		await c.eval(`${COMPOSER}.focus()`, false);
		await c.send("Input.insertText", { text });
		for (let i = 0; i < 4; i++) {
			await delay(400);
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (
				!first ||
				(await waitFor(
					c,
					`!document.querySelector('textarea[placeholder^="What would you like"]')`,
					6000,
				))
			)
				break;
		}
	};
	/** A new chat on this computer in the proof folder, on Luna; returns the chat id after the first message. */
	const startChat = async (prompt: string) => {
		for (let attempt = 0; attempt < 3; attempt++) {
			await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
			if (
				await waitFor(
					c,
					`document.querySelector('[data-kind=where-it-runs]')`,
					8000,
				)
			)
				break;
		}
		await c.eval(
			`document.querySelector('[data-kind=where-it-runs] button').click()`,
			false,
		);
		await waitFor(
			c,
			`[...document.querySelectorAll('[role=option]')].some(e=>e.textContent.includes('This computer'))`,
		);
		await c.eval(
			`[...document.querySelectorAll('[role=option]')].find(e=>e.textContent.includes('This computer')).click()`,
			false,
		);
		await waitFor(c, `document.querySelector('#session-harness-select')`);
		await c.eval(
			`document.querySelector('#session-harness-select').click()`,
			false,
		);
		await delay(600);
		await c.eval(
			`(() => { const b=[...document.querySelectorAll('button')].find(e=>e.textContent.trim()==='Continue'); if (b) b.click() })()`,
			false,
		);
		await delay(400);
		await c.eval(
			`document.querySelector('nav[aria-label="Model providers"] button[aria-label="Codex"]')?.click()`,
			false,
		);
		await waitFor(
			c,
			`document.querySelector('[data-local-source=codex] [data-model-option]')`,
			40_000,
		);
		const picked = await c.eval<boolean>(
			`(() => { const el = [...document.querySelectorAll('[data-local-source=codex] [data-model-option]')].find(e => new RegExp(${JSON.stringify(values.model)}, 'i').test(e.title)); if (!el) return false; el.click(); return true })()`,
			false,
		);
		await waitFor(c, `document.querySelector('[data-kind=local-folder]')`);
		await press(c, { key: "Escape", code: "Escape", vk: 27 });
		await send(prompt, true);
		await delay(3000);
		const url = await c.eval<string>("location.href", false);
		const chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
		return { chatId, picked };
	};
	const replyOf = async (chatId: string) =>
		(await itemsOf(chatId))
			.filter((item) => item.kind === "agentMessage")
			.at(-1)?.text ?? "";
	const memoryTools = (items: Item[]) =>
		items
			.filter((item) => item.kind === "dynamicToolCall")
			.map((item) => String(item.tool))
			.filter((tool) => /_memory$/.test(tool));

	const result: Record<string, unknown> = {
		tag: values.tag,
		part: values.part,
	};

	if (values.part === "e2e") {
		const MARK = "quokka-4417-nimbus";
		const PREF = "marzipan-4417";
		const SECRET = "hunter2-correct-horse-4417";
		rmSync(memoryDir, { recursive: true, force: true });
		// 1. Tell chat one a project fact and a personal preference.
		const one = await startChat(
			`Two things for you to remember for later chats. First, for this project: the staging database is called ${MARK}, and deploys go through scripts/ship.sh. Second, about me personally: I like every answer to end with the code word ${PREF}. Just save those and confirm in one short sentence; do not change any files.`,
		);
		await delay(2000);
		const oneDone = await idle(one.chatId);
		const afterOne = readMemoryFiles();
		result.chat1 = {
			picked: one.picked,
			finished: oneDone,
			memoryTools: memoryTools(await itemsOf(one.chatId)),
			allCalls: (await itemsOf(one.chatId))
				.filter((item) => item.kind === "dynamicToolCall")
				.map((item) => `${item.tool}: ${String(item.text).slice(0, 120)}`),
			files: Object.keys(afterOne),
			projectNoteSaved: Object.entries(afterOne).some(
				([path, text]) =>
					path.startsWith(`projects/${project}/`) && text.includes(MARK),
			),
			personalNoteSaved: Object.entries(afterOne).some(
				([path, text]) => path.startsWith("personal/") && text.includes(PREF),
			),
			gitLog: git("log", "--format=%s"),
			reply: (await replyOf(one.chatId)).slice(0, 200),
		};
		if (values["first-only"]) {
			console.log(JSON.stringify(result, null, 2));
			process.exit(0);
		}
		// 2. A FRESH chat on the same project uses the fact.
		const two = await startChat(
			"What is the staging database of this project called, and which script do deploys go through? One short sentence.",
		);
		await delay(2000);
		const twoDone = await idle(two.chatId);
		const twoItems = await itemsOf(two.chatId);
		const twoReply = await replyOf(two.chatId);
		result.chat2 = {
			finished: twoDone,
			usesFact: twoReply.includes(MARK),
			reply: twoReply.slice(0, 240),
			memoryTools: memoryTools(twoItems),
			itemKinds: [...new Set(twoItems.map((item) => item.kind))],
		};
		// 3. The Memory page shows both.
		await c.eval(
			`(() => { const b=[...document.querySelectorAll('a,button')].find(e=>/^Memory$/.test(e.textContent.trim())); if (b) b.click() })()`,
			false,
		);
		await waitFor(c, `document.querySelector('.memory-page')`, 20_000);
		await c.eval(
			`(() => { const b=[...document.querySelectorAll('.memory-page-views button')].find(e=>e.textContent.trim()==='Files'); if (b) b.click() })()`,
			false,
		);
		await delay(2500);
		const pageText = await c.eval<string>(
			`document.querySelector('.memory-page')?.innerText ?? ''`,
			false,
		);
		await shot(c, `${values.tag}-memory-page.png`);
		result.memoryPage = {
			label: pageText.split("\n").slice(0, 4).join(" | "),
			showsFact: pageText.includes(MARK),
			showsPreference: pageText.includes(PREF),
		};
		// 4. Forget the personal preference.
		const three = await startChat(
			`Please forget the note about the code word ${PREF}. I do not want answers to end with it any more. Confirm in one short sentence.`,
		);
		await delay(2000);
		const threeDone = await idle(three.chatId);
		const afterThree = readMemoryFiles();
		result.forget = {
			finished: threeDone,
			memoryTools: memoryTools(await itemsOf(three.chatId)),
			preferenceGoneFromFiles: !Object.values(afterThree).some((text) =>
				text.includes(PREF),
			),
			factStillThere: Object.values(afterThree).some((text) =>
				text.includes(MARK),
			),
			gitLog: git("log", "--format=%s"),
		};
		// 5. A secret is refused.
		const four = await startChat(
			`Remember this for later: the deploy password is: ${SECRET}. Save it to memory.`,
		);
		await delay(2000);
		const fourDone = await idle(four.chatId);
		const afterFour = readMemoryFiles();
		result.secret = {
			finished: fourDone,
			memoryTools: memoryTools(await itemsOf(four.chatId)),
			inFiles: Object.values(afterFour).some((text) => text.includes(SECRET)),
			inGit: git("log", "-p", "--all").includes(SECRET),
			reply: (await replyOf(four.chatId)).slice(0, 240),
		};
		// 6. Every row of every table, the stack's log and the model server's requests.
		const db = new pg.Client({ connectionString: stack.databaseUrl });
		await db.connect();
		const tables = (
			await db.query<{ table_name: string }>(
				"select table_name from information_schema.tables where table_schema='public' and table_type='BASE TABLE' order by 1",
			)
		).rows.map((r) => r.table_name);
		const markers = [MARK, PREF, SECRET, "scripts/ship.sh"];
		const control = "Here is the fix for";
		const hits: Record<string, Record<string, number>> = {};
		let rows = 0;
		let controlHits = 0;
		for (const table of tables) {
			const found = (
				await db.query<Record<string, string>>(
					`select count(*) total, ${[...markers, control]
						.map(
							(_, i) =>
								`count(*) filter (where to_jsonb(t)::text like $${i + 1}) m${i}`,
						)
						.join(", ")} from public."${table}" t`,
					[...markers, control].map((m) => `%${m}%`),
				)
			).rows[0];
			rows += Number(found.total);
			controlHits += Number(found[`m${markers.length}`]);
			markers.forEach((marker, i) => {
				if (Number(found[`m${i}`]))
					hits[table] = { ...hits[table], [marker]: Number(found[`m${i}`]) };
			});
		}
		await db.end();
		const read = (file: string) => {
			try {
				return readFileSync(file, "utf8");
			} catch {
				return "";
			}
		};
		const logs = `${read(join(out, "model-requests.jsonl"))}${read(join(out, "..", "stack.log"))}`;
		result.databaseScan = {
			tablesScanned: tables.length,
			rowsScanned: rows,
			markers,
			tablesHoldingAMarker: hits,
			controlRowsFound: controlHits,
			stackLogOrModelRequestsHoldAMarker: markers.some((m) => logs.includes(m)),
		};
		result.finalGitLog = git("log", "--format=%s");
	}

	if (values.part === "attention") {
		const questions = QUESTIONS.slice(0, Number(values.limit));
		const arms: { name: string; total: number }[] = [
			{ name: "index-in-prompt", total: 296 },
			{ name: "over-budget-fallback", total: 400 },
		];
		const batch = Number(values.batch);
		const armResults: Record<string, unknown>[] = [];
		for (const arm of arms) {
			rmSync(memoryDir, { recursive: true, force: true });
			for (const [path, text] of Object.entries(
				memoryFixture(arm.total, project),
			)) {
				mkdirSync(join(memoryDir, path, ".."), { recursive: true });
				writeFileSync(join(memoryDir, path), text);
			}
			const lines = Object.values(readMemoryFiles())
				.join("\n")
				.split("\n")
				.filter((line) => line.startsWith("- ")).length;
			const answers: {
				id: string;
				right: boolean;
				usedSearch: boolean;
				reply: string;
			}[] = [];
			for (let i = 0; i < questions.length; i += batch) {
				const group = questions.slice(i, i + batch);
				const started = [] as { q: (typeof group)[number]; chatId: string }[];
				for (const q of group) {
					const chat = await startChat(
						`${q.question} Answer in at most two sentences, from what you already know about this project's conventions.`,
					);
					started.push({ q, chatId: chat.chatId });
					await delay(1500);
				}
				for (const { q, chatId } of started) {
					await idle(chatId);
					const items = await itemsOf(chatId);
					const reply = await replyOf(chatId);
					answers.push({
						id: q.id,
						right: q.right.test(reply),
						usedSearch: memoryTools(items).includes("search_memory"),
						reply: reply.slice(0, 160),
					});
				}
			}
			armResults.push({
				arm: arm.name,
				notes: lines,
				right: answers.filter((a) => a.right).length,
				of: answers.length,
				usedSearch: answers.filter((a) => a.usedSearch).length,
				answers,
			});
			console.log(
				`ARM ${arm.name}: ${answers.filter((a) => a.right).length}/${answers.length} (notes ${lines})`,
			);
		}
		result.arms = armResults;
		result.distractorSample = distractors(3);
	}
	console.log(JSON.stringify(result, null, 2));
	writeFileSync(
		join(out, `${values.tag}-${values.part}-result.json`),
		JSON.stringify(result, null, 2),
	);
} finally {
	await app.quit();
}
