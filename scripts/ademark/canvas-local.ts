// Real-Electron proof of visuals (canvas and inline artifacts) in a chat on this computer
// (docs/local-execution.md, "Visuals in a local chat").
//
//   node --import tsx scripts/ademark/canvas-local.ts --out <stack out dir> --app <work dir> \
//     --prompts "chat one first||its follow-up@@chat two" [--ui] [--tag name] [--port 49420]
//
// Needs the stack (stack.ts) and a prepared profile (e2e2/setup-app.ts) whose home has the Codex CLI's
// login at .codex/auth.json (it is adopted with "Use it": the ChatGPT plan, no paid key). Each chat
// runs on GPT-6 Luna on this computer; the report says per chat which surface the agent used (a canvas
// card, an inline artifact block, or text only). `--ui` then opens the last canvas in the right panel,
// reads the revision switcher, reloads, and checks the card again. Hidden app (YTIMESY_DEV_HIDE_WINDOW),
// own CDP port, page screenshots only (never the screen).
import { readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { Cdp, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		app: { type: "string" },
		port: { type: "string", default: "49420" },
		prompts: { type: "string" },
		tag: { type: "string", default: "run" },
		ui: { type: "boolean", default: false },
		model: { type: "string", default: "luna" },
	},
});
if (!values.out || !values.app || !values.prompts)
	throw new Error("--out, --app and --prompts are required");
const out = resolve(values.out);
const work = resolve(values.app);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const port = Number(values.port);
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"]')`;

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

const app = launch({
	profile: join(work, "profile"),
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
type Summary = {
	kind: string;
	tool?: unknown;
	title?: unknown;
	revision?: unknown;
	htmlLen?: unknown;
	text: string;
};
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await waitFor(c, COMPOSER, 60_000);
	await delay(2500);
	const result: Record<string, unknown> = { tag: values.tag };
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
				`window.ytimesyDesktop.chats.page({ chatId: ${JSON.stringify(id)} }).then(p => JSON.stringify((p.items || []).map(i => ({ kind: i.kind, tool: i.tool, title: i.title, revision: i.revision, htmlLen: typeof i.html === 'string' ? i.html.length : i.html, text: String(i.text || i.message || i.output || '').slice(0, 400) }))))`,
			)
			.then((text) => JSON.parse(text) as Summary[])
			.catch(() => [] as Summary[]);
	const idle = async (chatId: string) => {
		for (let i = 0; i < 1200; i++) {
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
	const newLocalChat = async () => {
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
			await shot(c, `${values.tag}-no-new-chat-${attempt}.png`);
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
		return picked;
	};

	const chats: unknown[] = [];
	let lastCanvasChat = "";
	for (const [n, scenario] of values.prompts.split("@@").entries()) {
		const picked = await newLocalChat();
		let chatId = "";
		const turns: unknown[] = [];
		for (const [t, prompt] of scenario.split("||").entries()) {
			await send(prompt, t === 0);
			if (t === 0) {
				await delay(3000);
				const url = await c.eval<string>("location.href", false);
				chatId = url.split("/thread/")[1]?.split(/[?#]/)[0] ?? "";
			}
			await delay(2000);
			const finished = await idle(chatId);
			await delay(1500);
			turns.push({ prompt, finished });
		}
		const items = await itemsOf(chatId);
		const canvases = items.filter((item) => item.kind === "canvas");
		const artifacts = items.filter(
			(item) =>
				item.kind === "agentMessage" && item.text.includes("```artifact"),
		);
		const surface = canvases.length
			? "canvas"
			: artifacts.length
				? "artifact"
				: "text";
		if (canvases.length) lastCanvasChat = chatId;
		await shot(c, `${values.tag}-chat-${n + 1}.png`);
		chats.push({
			chat: n + 1,
			chatId,
			pickedModel: picked,
			surface,
			canvases: canvases.map((item) => [
				item.title,
				item.revision,
				item.htmlLen,
			]),
			tools: items
				.filter((item) => item.kind === "dynamicToolCall")
				.map((item) => item.tool),
			reply: items
				.filter((item) => item.kind === "agentMessage")
				.at(-1)
				?.text.slice(0, 200),
			turns,
		});
	}
	result.chats = chats;

	if (values.ui && lastCanvasChat) {
		await c.eval(
			`(() => { const a=[...document.querySelectorAll('a')].find(e=>e.href.includes(${JSON.stringify(lastCanvasChat)})); if (a) a.click() })()`,
			false,
		);
		await delay(2500);
		result.cardsInThread = await c.eval(
			`document.querySelectorAll('article.canvas-card').length`,
			false,
		);
		await c.eval(
			`[...document.querySelectorAll('button.canvas-card-open')].at(-1)?.click()`,
			false,
		);
		await waitFor(c, `document.querySelector('.canvas-revisions')`, 15_000);
		await delay(3000);
		result.panel = await c.eval(
			`JSON.stringify({ revisions: document.querySelector('.canvas-revisions')?.textContent, frames: document.querySelectorAll('iframe').length, theme: getComputedStyle(document.documentElement).colorScheme })`,
			false,
		);
		await shot(c, `${values.tag}-open.png`);
		await c.send("Page.reload");
		await delay(3000);
		await waitFor(c, `document.querySelector('article.canvas-card')`, 30_000);
		await delay(3000);
		result.afterReload = await c.eval(
			`JSON.stringify({ cards: document.querySelectorAll('article.canvas-card').length, thumbs: [...document.querySelectorAll('article.canvas-card')].map(a => a.querySelector('iframe') ? 'frame' : 'icon') })`,
			false,
		);
		await shot(c, `${values.tag}-reload.png`);
	}
	console.log(JSON.stringify(result, null, 2));
	writeFileSync(
		join(out, `${values.tag}-result.json`),
		JSON.stringify(result, null, 2),
	);
} finally {
	await app.quit();
}
