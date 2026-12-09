// Real-Electron proof of Settings > Import > Browse (hidden app, fixture HOME of
// fake agent sessions, throwaway profile and database):
//
//   ADEMARK_APP=<electron binary> ADEMARK_APP_DIR=packages/desktop \
//   node --import tsx scripts/ademark/settings-browse-proof.ts --out <dir> --label before|after [--port 9911]
//
// Needs stack.ts and `measure.ts --tests setup` in the same --out. For each
// agent: Settings > Import is opened, Browse is clicked, and the script records
// whether the dialog is on top and clickable, then picks a session and checks
// the new-chat composer takes it. Page screenshots only (CDP).
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { createAgentFixtureHome } from "../../src/local-sessions/test-fixture-home";
import { Cdp, copyProfile, launch, pageTarget } from "./lib";

const { values } = parseArgs({
	options: {
		out: { type: "string" },
		port: { type: "string", default: "9911" },
		label: { type: "string", default: "run" },
		agents: { type: "string", default: "claude,codex" },
	},
});
if (!values.out) throw new Error("--out <dir> is required");
const out = resolve(values.out);
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	modelUrl: string;
};
const shots = join(out, "shots");
mkdirSync(shots, { recursive: true });
const label = values.label as string;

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
async function shot(c: Cdp, name: string) {
	const { data } = await c.send("Page.captureScreenshot", { format: "png" });
	writeFileSync(
		join(shots, `${label}-${name}.png`),
		Buffer.from(data, "base64"),
	);
}

const fixture = createAgentFixtureHome();
const profile = join(out, `profile-browse-${label}`);
copyProfile(join(out, "profile-base"), profile);
const file = join(profile, "local-chats.json");
const saved = JSON.parse(readFileSync(file, "utf8"));
saved.folders = [...new Set([...(saved.folders ?? []), fixture.repo])];
writeFileSync(file, JSON.stringify(saved), { mode: 0o600 });

const port = Number(values.port);
const results: Record<string, unknown> = {};
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(out, "home"),
	modelUrl: stack.modelUrl,
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_HIDE_WINDOW: "1",
		YTIMESY_AGENT_SESSIONS_HOME: fixture.home,
	},
});
try {
	const target = await pageTarget(port, 90_000);
	const c = await Cdp.connect(target.webSocketDebuggerUrl);
	await c.send("Runtime.enable");
	await c.send("Log.enable");
	await c.send("Page.enable");
	const logs: string[] = [];
	c.on("Runtime.consoleAPICalled", (p) => {
		const line = (p.args ?? [])
			.map((a: { value?: unknown; description?: string }) =>
				String(a.value ?? a.description),
			)
			.join(" ");
		if (p.type === "error" || p.type === "warning")
			logs.push(`${p.type} ${line.slice(0, 240)}`);
	});
	c.on("Runtime.exceptionThrown", (p) =>
		logs.push(`exception ${JSON.stringify(p).slice(0, 240)}`),
	);
	c.on("Log.entryAdded", (p) =>
		logs.push(`log ${p.entry?.level} ${String(p.entry?.text).slice(0, 200)}`),
	);
	await waitFor(
		c,
		`document.querySelector('textarea[placeholder^="What would you like"]')`,
		60_000,
	);
	await delay(2500);
	const base = await c.eval<string>("location.origin", false);
	for (const agent of (values.agents as string).split(",")) {
		const row: Record<string, unknown> = {};
		results[agent] = row;
		await c.send("Page.navigate", { url: `${base}/?settings=import` });
		row.rowShown = await waitFor(
			c,
			`document.querySelector('.settings-row[data-agent="${agent}"] button')`,
			40_000,
		);
		await delay(500);
		if (agent === "claude") await shot(c, "01-settings");
		await c.eval(
			`document.querySelector('.settings-row[data-agent="${agent}"] button').click()`,
			false,
		);
		row.dialogInDom = await waitFor(
			c,
			`document.querySelector('.agent-session-dialog')`,
			15_000,
		);
		await delay(800);
		await shot(c, `02-after-browse-${agent}`);
		row.state = await c.eval<unknown>(
			`(() => {
				const d = document.querySelector('.agent-session-dialog');
				if (!d) return null;
				const r = d.getBoundingClientRect();
				const hit = document.elementFromPoint(r.left + r.width / 2, r.top + 24);
				const z = (el) => el ? getComputedStyle(el).zIndex : null;
				return {
					settingsOpen: Boolean(document.querySelector('.settings-panel')),
					topAtDialogCenter: hit ? hit.className || hit.tagName : null,
					dialogOnTop: Boolean(hit && d.contains(hit)),
					dialogZ: z(d),
					settingsZ: z(document.querySelector('.settings-overlay')),
					rows: document.querySelectorAll('.agent-sessions-row').length,
					rowAgents: [...new Set([...document.querySelectorAll('.agent-sessions-row')].map(e => e.dataset.agent))],
					bodyPointerEvents: getComputedStyle(document.body).pointerEvents,
				};
			})()`,
			false,
		);
		// Pick the first session from the dialog.
		row.clicked = await c.eval<boolean>(
			`(() => { const el = document.querySelector('.agent-session-dialog .agent-sessions-row'); if (!el) return false; el.click(); return true; })()`,
			false,
		);
		row.chip = await waitFor(
			c,
			`document.querySelector('.continuing-chip')`,
			20_000,
		);
		row.chipText = await c
			.eval<string>(
				`document.querySelector('.continuing-chip')?.textContent`,
				false,
			)
			.catch(() => null);
		row.settingsClosed = await c.eval<boolean>(
			`!document.querySelector('.settings-panel')`,
			false,
		);
		await shot(c, `03-composer-${agent}`);
	}
	results.logs = [...new Set(logs)].slice(0, 20);
	console.log(JSON.stringify(results, null, 2));
	writeFileSync(
		join(out, `browse-${label}.json`),
		JSON.stringify(results, null, 2),
	);
	c.close();
} finally {
	app.kill();
}
