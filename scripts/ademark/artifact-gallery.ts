// Gallery of every inline artifact type as the desktop app really draws it (hidden window, own
// stack/profile/ports, scripted model that replies with one fence of each type plus an invalid one).
// CDP page screenshots at device scale factor 2 in two widths. The app has one theme (dark).
//
//   ADEMARK_APP=<electron> ADEMARK_APP_DIR=<packages/desktop> \
//   node --import tsx scripts/ademark/artifact-gallery.ts --out <dir> [--port 9951] [--tag before]
//
// Needs stack.ts running in the same --out. Shots go to <out>/shots/<type>-dark-<width>-<tag>.png.
// Everything it starts is killed on exit. No model spend.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { DESIGNED_HTML } from "./artifact-gallery-html";
import { Cdp, type Launched, launch, pageTarget } from "./lib";
import { startScriptedModel } from "./scripted-model";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "9951" },
		tag: { type: "string", default: "after" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const port = Number(values.port);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
};
const work = join(out, "gallery-work");
const repo = join(work, "code", "gallery-app");
const profile = join(work, "profile");
const home = join(work, "home");
const shots = join(out, "shots");
const COMPOSER = `document.querySelector('textarea[placeholder^="What would you like"], textarea[placeholder^="Follow up"], textarea[placeholder^="Message"], textarea')`;
const launched: Launched[] = [];
const results: Record<string, unknown> = {};

const block = (spec: unknown) =>
	`\`\`\`artifact\n${JSON.stringify(spec)}\n\`\`\``;
const months = ["Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const longText =
	"The checkout form re-validates every field on each keystroke, which blocks the main thread on slow phones; the fix batches validation to blur and submit, keeps the inline error text, and adds a regression test for the iOS autofill path that triggered the original report";
const GALLERY: [string, string][] = [
	[
		"stat",
		block({
			type: "stat",
			title: "Launch, first 5 hours",
			stats: [
				{ label: "Views", value: 2436, delta: "+18%", note: "vs. last launch" },
				{ label: "Visitors", value: 70, delta: "-4%" },
				{ label: "Stars", value: 10, note: "all from the post" },
				{ label: "Revenue", value: "$1,240.50", delta: "+$310" },
			],
		}),
	],
	[
		"bar",
		block({
			type: "bar",
			title: "Cost by option",
			x: ["A", "B", "C"],
			series: [{ name: "USD", y: [12, 45, 30] }],
		}),
	],
	[
		"line",
		block({
			type: "line",
			title: "Weekly signups by channel",
			x: months,
			series: [
				{ name: "Organic", y: [120, 180, 260, 240, 410, 520] },
				{ name: "Referral", y: [40, 60, 90, 150, 170, 300] },
				{ name: "Paid", y: [10, 90, 140, 80, 60, 55] },
			],
		}),
	],
	[
		"table",
		block({
			type: "table",
			title: "Open threads",
			columns: ["Thread", "State", "Cost", "Notes"],
			rows: [
				["Checkout validation", "Needs you", 4.2, longText],
				["Fix flaky e2e", "Done", 1.35, "Merged"],
				["Billing page copy", "Failed", 0.8, "Tests red on main"],
				["Search index", "Running", 6.1, null],
				["Docs sweep", "Done", 0.4, "-"],
				["Onboarding tour", "Done", 2.25, "Shipped Tuesday"],
				["Rate limiter", "Failed", 3.9, "Needs Redis in CI"],
				["Mobile nav", "Running", 1.1, ""],
				["Export to CSV", "Done", 0.95, "Large files stream"],
				["Dark mode audit", "Done", 0.6, ""],
				["Webhook retries", "Needs you", 2.8, "Which backoff?"],
				["Audit log", "Done", 5.4, "Behind a flag"],
			],
		}),
	],
	[
		"timeline",
		block({
			type: "timeline",
			title: "What shipped this week",
			events: [
				{
					label: "Onboarding tour",
					at: "Mon",
					detail: "New users see three steps",
					status: "done",
				},
				{
					label: "Export to CSV",
					at: "Tue",
					detail: "Large files stream",
					status: "done",
				},
				{ label: "Audit log behind a flag", at: "Wed", status: "done" },
				{
					label: "Rate limiter",
					at: "Thu",
					detail: longText,
					status: "active",
				},
				{ label: "Webhook retries", at: "Fri", status: "todo" },
			],
		}),
	],
	[
		"checklist",
		block({
			type: "checklist",
			title: "Before launch",
			items: [
				{ text: "Run the full suite", done: true },
				{ text: "Update the changelog", done: true },
				{ text: longText, done: false },
				{ text: "Tell support", done: false },
			],
		}),
	],
	[
		"tabs",
		block({
			type: "dashboard",
			title: "Costs by thread and week",
			tabs: [
				{
					name: "By thread",
					type: "bar",
					x: ["Search", "Billing", "Docs", "Tour"],
					series: [{ name: "USD", y: [6.1, 0.8, 0.4, 2.25] }],
				},
				{
					name: "By week",
					type: "line",
					x: ["W1", "W2", "W3"],
					series: [{ name: "USD", y: [4, 9, 6.5] }],
				},
				{
					name: "Table",
					type: "table",
					columns: ["Thread", "USD"],
					rows: [
						["Search", 6.1],
						["Billing", 0.8],
					],
				},
			],
		}),
	],
	[
		"dashboard",
		block({
			type: "dashboard",
			title: "Launch, first 5 hours",
			stats: [
				{ label: "Views", value: 2436, delta: "+18%" },
				{ label: "Visitors", value: 70 },
				{ label: "Stars", value: 10 },
			],
			tabs: [
				{
					name: "Traffic",
					type: "bar",
					x: ["0h", "1h", "2h", "3h", "4h"],
					series: [{ name: "Views", y: [210, 640, 590, 420, 310] }],
				},
				{
					name: "Pages",
					type: "table",
					columns: ["Page", "Visitors"],
					rows: [
						["/", 41],
						["/docs", 17],
					],
				},
				{
					name: "Plan",
					type: "checklist",
					items: [
						{ text: "Reply to comments", done: true },
						{ text: "Post the follow-up" },
					],
				},
			],
		}),
	],
	[
		"html",
		block({
			type: "html",
			title: "Three-box flow",
			height: 200,
			html: `<!doctype html><html><body style="margin:0;background:#080808;color:#ededed;font:13px system-ui"><svg viewBox="0 0 480 120" width="100%"><g fill="none" stroke="#8a8f98"><rect x="10" y="30" width="120" height="60" rx="8"/><rect x="180" y="30" width="120" height="60" rx="8"/><rect x="350" y="30" width="120" height="60" rx="8"/><path d="M130 60h50M300 60h50"/></g><g fill="#ededed" text-anchor="middle"><text x="70" y="65">Browser</text><text x="240" y="65">Edge</text><text x="410" y="65">Database</text></g></svg></body></html>`,
		}),
	],
	...(process.env.GALLERY_NO_DESIGNED
		? []
		: DESIGNED_HTML.map(
				([name, title, html]) =>
					[
						`html-${name}`,
						block({ type: "html", title, height: 240, html }),
					] as [string, string],
			)),
	[
		"invalid",
		'```artifact\n{"type":"bar","title":"Broken","x":["a","b"],"series":[{"name":"s","y":[1]}]}\n```',
	],
];
const REPLY = GALLERY.map(([name, fence]) => `MARK-${name}\n\n${fence}`).join(
	"\n\n",
);

const finish = (code: number) => {
	console.log(JSON.stringify(results, null, 1));
	for (const app of launched) app.kill();
	process.exit(code);
};
setTimeout(() => {
	results.timedOut = true;
	finish(2);
}, 600_000).unref?.();
for (const event of ["uncaughtException", "unhandledRejection"] as const)
	process.on(event, (error) => {
		results.crash = String(error).slice(0, 300);
		finish(1);
	});

const gitConfig = join(work, "gitconfig");
const gitEnv = {
	...process.env,
	GIT_CONFIG_GLOBAL: gitConfig,
	GIT_AUTHOR_NAME: "Proof",
	GIT_AUTHOR_EMAIL: "proof@example.com",
	GIT_COMMITTER_NAME: "Proof",
	GIT_COMMITTER_EMAIL: "proof@example.com",
};
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, env: gitEnv, encoding: "utf8" }).trim();
rmSync(work, { recursive: true, force: true });
for (const dir of [repo, shots, home]) mkdirSync(dir, { recursive: true });
writeFileSync(gitConfig, "");
git(repo, "init", "--quiet", "-b", "main");
writeFileSync(join(repo, "README.md"), "# gallery\n");
git(repo, "add", ".");
git(repo, "commit", "--quiet", "-m", "first");

async function waitFor(c: Cdp, expression: string, timeoutMs = 30_000) {
	const end = Date.now() + timeoutMs;
	for (;;) {
		try {
			if (await c.eval<boolean>(`Boolean(${expression})`, false)) return true;
		} catch {
			// navigating
		}
		if (Date.now() > end) return false;
		await delay(100);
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
	for (let attempt = 0; attempt < 8; attempt++) {
		try {
			await waitFor(c, COMPOSER, 15_000);
			await c.eval(`${COMPOSER}?.focus()`, false);
			await c.eval(`${COMPOSER}?.select()`, false);
			await c.send("Input.insertText", { text: message });
			await delay(300);
			if ((await c.eval<string>(`${COMPOSER}?.value`, false)) !== message)
				continue;
			await press(c, { key: "Enter", code: "Enter", vk: 13 });
			if (await waitFor(c, `(${COMPOSER}?.value ?? "") === ""`, 3000))
				return true;
		} catch {
			await delay(500);
		}
	}
	return false;
}
async function chooseModel(c: Cdp) {
	await waitFor(c, `document.querySelector('[data-kind=where-it-runs]')`);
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
	await waitFor(
		c,
		`document.querySelector('[data-local-source] [data-model-option]')`,
	);
	await c.eval(
		`(() => { const b = [...document.querySelectorAll('nav[aria-label="Model providers"] button')].find(b => /anthropic/i.test(b.getAttribute('aria-label') ?? '') && !b.hasAttribute('data-locked')); if (b) b.click(); })()`,
		false,
	);
	await delay(600);
	const picked = await c.eval<string>(
		`(() => { const o = document.querySelector('[data-local-source] [data-model-option]'); if (!o) return ''; o.click(); return o.textContent.trim().slice(0, 60); })()`,
		false,
	);
	await waitFor(
		c,
		`document.querySelector('[data-kind=local-folder]')`,
		10_000,
	);
	await press(c, { key: "Escape", code: "Escape", vk: 27 });
	return Boolean(picked);
}
async function attach() {
	const target = await pageTarget(port, 90_000, (u) =>
		u.startsWith(stack.origin),
	);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Network.enable");
	return c;
}

const model = await startScriptedModel({ decide: () => ({ text: REPLY }) });
const start = () => {
	const app = launch({
		profile,
		origin: stack.origin,
		port,
		home,
		modelUrl: model.url,
		extraEnv: {
			YTIMESY_LOCAL_FIRST: "*",
			YTIMESY_AGENT_SESSIONS_HOME: join(work, "no-sessions"),
			GIT_CONFIG_GLOBAL: gitConfig,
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
		const c = await attach();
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
			`window.ytimesyDesktop.local.setModelKey('anthropic','sk-ant-fake-artifact-qa')`,
		);
		await delay(1500);
		await app.quit();
		const file = join(profile, "local-chats.json");
		const saved = JSON.parse(readFileSync(file, "utf8"));
		saved.folders = [repo];
		writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });
	}
	start();
	const c = await attach();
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
	await press(c, { key: "O", code: "KeyO", vk: 79, modifiers: 12 });
	if (!(await chooseModel(c))) throw new Error("no model option");
	results.sent = await sendText(c, "gallery");
	await waitFor(c, `location.pathname.includes('/thread/')`, 20_000);
	await waitFor(
		c,
		`document.querySelectorAll('figure.artifact, .artifact-invalid').length >= ${GALLERY.length}`,
		90_000,
	);
	await delay(2500);
	results.figures = await c.eval<string[]>(
		`[...document.querySelectorAll('figure.artifact')].map(f => f.getAttribute('data-kind') + ':' + f.querySelectorAll('[role=tab]').length)`,
		false,
	);

	for (const width of [1440, 390]) {
		await c.send("Emulation.setDeviceMetricsOverride", {
			width,
			height: 1400,
			deviceScaleFactor: 2,
			mobile: width < 500,
		});
		await delay(1500);
		for (const [name] of GALLERY) {
			// The block sits between its MARK paragraph and the next one.
			const rect = await c.eval<{
				x: number;
				y: number;
				width: number;
				height: number;
			} | null>(
				String.raw`(() => {
  const marks = [...document.querySelectorAll('[data-role=assistant] p')].filter(p => p.textContent.trim().startsWith('MARK-'));
  const start = marks.find(p => p.textContent.trim() === 'MARK-${name}');
  if (!start) return null;
  const next = marks[marks.indexOf(start) + 1];
  const els = [];
  for (let e = start.nextElementSibling; e && e !== next; e = e.nextElementSibling) els.push(e);
  if (!els.length) return null;
  els[0].scrollIntoView({ block: 'center' });
  const rs = els.map(e => e.getBoundingClientRect());
  const left = Math.min(...rs.map(r => r.left)), top = Math.min(...rs.map(r => r.top));
  const right = Math.max(...rs.map(r => r.right)), bottom = Math.max(...rs.map(r => r.bottom));
  return { x: Math.max(0, left - 8), y: Math.max(0, top - 8), width: Math.min(innerWidth, right + 8) - Math.max(0, left - 8), height: bottom - top + 16 };
})()`,
				false,
			);
			await delay(name.startsWith("html") ? 1800 : 700);
			if (!rect) {
				results[`${name}-${width}`] = "not found";
				continue;
			}
			// Re-measure after the scroll settled.
			const settled = await c.eval<typeof rect>(
				String.raw`(() => {
  const marks = [...document.querySelectorAll('[data-role=assistant] p')].filter(p => p.textContent.trim().startsWith('MARK-'));
  const start = marks.find(p => p.textContent.trim() === 'MARK-${name}');
  const next = marks[marks.indexOf(start) + 1];
  const els = [];
  for (let e = start.nextElementSibling; e && e !== next; e = e.nextElementSibling) els.push(e);
  const rs = els.map(e => e.getBoundingClientRect());
  const left = Math.max(0, Math.min(...rs.map(r => r.left)) - 8), top = Math.max(0, Math.min(...rs.map(r => r.top)) - 8);
  const right = Math.min(innerWidth, Math.max(...rs.map(r => r.right)) + 8), bottom = Math.min(innerHeight, Math.max(...rs.map(r => r.bottom)) + 8);
  return { x: left, y: top, width: right - left, height: bottom - top };
})()`,
				false,
			);
			const { data } = await c.send<{ data: string }>(
				"Page.captureScreenshot",
				{ format: "png", clip: { ...settled, scale: 1 } },
			);
			writeFileSync(
				join(shots, `${name}-dark-${width}-${values.tag}.png`),
				Buffer.from(data, "base64"),
			);
		}
		// The full chat at this width too.
		await c.eval(
			`document.querySelector('[data-role=assistant]')?.scrollIntoView({block:'start'})`,
			false,
		);
		await delay(500);
		const { data } = await c.send<{ data: string }>("Page.captureScreenshot", {
			format: "png",
		});
		writeFileSync(
			join(shots, `page-dark-${width}-${values.tag}.png`),
			Buffer.from(data, "base64"),
		);
	}
	await c.send("Emulation.clearDeviceMetricsOverride");
	await model.stop();
	finish(0);
} catch (error) {
	results.failure = String(error).slice(0, 400);
	finish(1);
}
