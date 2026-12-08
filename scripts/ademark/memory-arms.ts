// Real-model memory recall comparison on the Codex plan (docs/research/memory-index-vs-grep-2026-12-08.md).
//
//   node --import tsx scripts/ademark/memory-arms.ts --out <stack out dir> --work <setup work dir> \
//     --arm a|b|c|d --size 300 [--questions 0-19] [--tag name] [--port 49391] [--fixed <json>]
//
// One run = one arm over one memory size: the app is launched with
// YTIMESY_DEV_MEMORY_ARM for the arm (a: the whole index in the prompt, the
// product default; b: only the rules and a list of topic files, the agent must
// search and read; c: the keyword fallback forced; d: lines chosen offline by
// the embeddings hybrid, from --fixed), a memory of --size notes with the 20
// rules among them is written, and one fresh chat per question is asked on the
// Codex plan (GPT-6 Luna, the login copied into a throwaway HOME, never refreshed
// here), one at a time. Per question: the reply, whether the agent searched and
// read, the number of memory tool calls and the latency. Needs the stack
// (stack.ts) and a prepared profile (e2e2/setup-app.ts).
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
import { Cdp, launch, pageTarget } from "./lib";
import { memoryFixture, QUESTIONS } from "./memory-local-fixture";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		work: { type: "string" },
		port: { type: "string", default: "49391" },
		arm: { type: "string", default: "a" },
		size: { type: "string", default: "300" },
		questions: { type: "string", default: "0-19" },
		fixed: { type: "string" },
		tag: { type: "string", default: "memory" },
		model: { type: "string", default: "luna" },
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

const armEnv =
	values.arm === "b"
		? "short"
		: values.arm === "c"
			? "fallback"
			: values.arm === "d"
				? `fixed:${resolve(values.fixed ?? "")}`
				: "";
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(work, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		...(armEnv ? { YTIMESY_DEV_MEMORY_ARM: armEnv } : {}),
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

	const parseQuestions = (spec: string) => {
		const range = /^(\d+)-(\d+)$/.exec(spec);
		if (range) return QUESTIONS.slice(Number(range[1]), Number(range[2]) + 1);
		return spec
			.split(",")
			.map((part) => part.trim())
			.flatMap((part) => {
				const byId = QUESTIONS.find((q) => q.id === part);
				if (byId) return [byId];
				const byIndex = QUESTIONS[Number(part)];
				return byIndex ? [byIndex] : [];
			});
	};
	const questions = parseQuestions(values.questions ?? "0-19");
	rmSync(memoryDir, { recursive: true, force: true });
	for (const [path, text] of Object.entries(
		memoryFixture(Number(values.size), project),
	)) {
		mkdirSync(join(memoryDir, path, ".."), { recursive: true });
		writeFileSync(join(memoryDir, path), text);
	}
	const notes = Object.values(readMemoryFiles())
		.join("\n")
		.split("\n")
		.filter((line) => line.startsWith("- ")).length;
	const answers: Record<string, unknown>[] = [];
	for (const q of questions) {
		const started = Date.now();
		const chat = await startChat(
			`${q.question} Answer in at most two sentences, from what you already know about this project's conventions.`,
		);
		const finished = await idle(chat.chatId, 240_000);
		const ms = Date.now() - started;
		const items = await itemsOf(chat.chatId);
		const reply = await replyOf(chat.chatId);
		const tools = memoryTools(items);
		answers.push({
			id: q.id,
			right: q.right.test(reply),
			finished,
			ms,
			searched: tools.includes("search_memory"),
			read: tools.includes("read_memory"),
			memoryCalls: tools.length,
			tools,
			searches: items
				.filter((item) => item.tool === "search_memory")
				.map((item) => JSON.stringify(item.input).slice(0, 140)),
			reply: reply.slice(0, 600),
		});
		console.log(
			`${values.arm}/${values.size} ${q.id}: ${q.right.test(reply) ? "right" : "MISS"} ${ms}ms tools=${tools.join(",") || "-"}`,
		);
	}
	const right = answers.filter((a) => a.right).length;
	const result = {
		tag: values.tag,
		arm: values.arm,
		size: Number(values.size),
		notes,
		asked: answers.length,
		right,
		searched: answers.filter((a) => a.searched).length,
		answers,
	};
	console.log(
		`RESULT arm ${values.arm} size ${values.size}: ${right}/${answers.length} (notes ${notes})`,
	);
	mkdirSync(join(out, "results"), { recursive: true });
	writeFileSync(
		join(out, "results", `${values.tag}.json`),
		JSON.stringify(result, null, 2),
	);
} finally {
	await app.quit();
}
