import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	clickInFrameOn,
	clickInMods,
	closeSettings,
	modLoaded,
	openModsSettings,
	shot,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

/** The fake source a plugin polls (no network in CI); the journey rewrites it. */
const SOURCE_DIR = mkdtempSync(join(tmpdir(), "plugin-data-"));
const SOURCE = join(SOURCE_DIR, "source.json");
const say = (count: number) =>
	JSON.stringify({ prs: [{ number: 7, checks: count }] });

const manifest = (value: Record<string, unknown>) =>
	JSON.stringify(value, null, 2);
const PLUGIN_JS = `const fs = require("node:fs");
const SOURCE = ${JSON.stringify(SOURCE)};
exports.activate = (y) => {
	let last = "";
	let reads = 0;
	const tick = () => {
		reads++;
		try {
			const text = fs.readFileSync(SOURCE, "utf8");
			if (text !== last) { last = text; y.data.publish("prs", JSON.parse(text)); }
		} catch (error) { y.data.publish("prs", { error: String(error.message) }); }
	};
	tick();
	setInterval(tick, 150);
	y.data.handle("refresh", () => { tick(); return { reads }; });
	y.data.handle("big", () => { try { y.data.publish("huge", "x".repeat(300 * 1024)); return "published"; } catch (error) { return error.message; } });
	y.data.handle("boom", () => { throw new Error("boom handler"); });
	y.data.handle("die", () => { setTimeout(() => process.exit(5)); return new Promise(() => {}); });
};`;
const IDLE_JS = `exports.activate = (y) => { y.data.publish("k", 1); };`;

/** The panel shows the plugin's data; it also mirrors a short line into status items (a sandboxed frame's DOM is not readable from outside). */
const PANEL = (
	label: string,
) => `<style>button{display:block;height:28px;width:100px;margin:0 0 4px}</style><button id="refresh">Refresh</button><button id="big">Big</button><button id="boom">Boom</button><button id="die">Die</button>
<pre id="out">Waiting for the plugin...</pre><pre id="note"></pre>
<script>
const out = document.getElementById("out");
const note = document.getElementById("note");
// ${label}
ytimesy.status.set("note", "");
ytimesy.data.subscribe("pr-checks", "prs", (u) => {
	out.textContent = u.ok ? "VALUE " + JSON.stringify(u.value) : "ERROR " + u.code + ": " + u.message;
	ytimesy.status.set("val", u.ok ? "V:" + JSON.stringify(u.value) : "E:" + u.code);
});
const say = (text) => { note.textContent = text; ytimesy.status.set("note", text); };
const run = (name) => ytimesy.data.call("pr-checks", name, {}).then(
	(r) => say("A:" + (typeof r === "string" ? r : JSON.stringify(r))),
	(e) => say("F:" + e.code));
for (const name of ["refresh", "big", "boom", "die"]) document.getElementById(name).onclick = () => run(name);
</script>`;

/** A probe panel: each refused read reports its typed code. */
const PROBE = (calls: string) => `<pre id="out">...</pre>
<script>
const done = (slot) => (e) => ytimesy.status.set(slot, e && e.code ? e.code : "ok");
${calls}
</script>`;
const status = (id: string) => ({ type: "status.item", id, title: id });
const LOGIC = "// logic frame";

const FILES: [string, string][] = [
	[
		"pr-checks/mod.json",
		manifest({
			id: "pr-checks",
			name: "PR checks",
			version: "1.0.0",
			api: 2,
			kind: "plugin",
			node: "plugin.js",
			description: "Live checks.",
		}),
	],
	["pr-checks/plugin.js", PLUGIN_JS],
	[
		"idle-plugin/mod.json",
		manifest({
			id: "idle-plugin",
			name: "Idle plugin",
			version: "1.0.0",
			api: 2,
			kind: "plugin",
			node: "plugin.js",
			description: "Never allowed.",
		}),
	],
	["idle-plugin/plugin.js", IDLE_JS],
	[
		"pr-panel/mod.json",
		manifest({
			id: "pr-panel",
			name: "PR panel",
			version: "1.0.0",
			api: 2,
			capabilities: ["data.read"],
			data: ["pr-checks"],
			main: "main.js",
			slots: [
				{ type: "panel.tab", id: "prs", title: "PRs", entry: "panel.html" },
				status("val"),
				status("note"),
			],
		}),
	],
	["pr-panel/main.js", LOGIC],
	["pr-panel/panel.html", PANEL("v1")],
	[
		"probe-none/mod.json",
		manifest({
			id: "probe-none",
			name: "Probe none",
			version: "1.0.0",
			api: 2,
			main: "main.js",
			slots: [
				{ type: "panel.tab", id: "p", title: "None", entry: "panel.html" },
				status("get"),
			],
		}),
	],
	["probe-none/main.js", LOGIC],
	[
		"probe-none/panel.html",
		PROBE(
			`ytimesy.data.get("pr-checks", "prs").then(done("get"), done("get"));`,
		),
	],
	[
		"probe-some/mod.json",
		manifest({
			id: "probe-some",
			name: "Probe some",
			version: "1.0.0",
			api: 2,
			capabilities: ["data.read"],
			data: ["idle-plugin", "ghost"],
			main: "main.js",
			slots: [
				{ type: "panel.tab", id: "p", title: "Some", entry: "panel.html" },
				status("unlisted"),
				status("notallowed"),
				status("notinstalled"),
				status("callblocked"),
			],
		}),
	],
	["probe-some/main.js", LOGIC],
	[
		"probe-some/panel.html",
		PROBE(
			`ytimesy.data.get("pr-checks", "prs").then(done("unlisted"), done("unlisted"));
ytimesy.data.get("idle-plugin", "k").then(done("notallowed"), done("notallowed"));
ytimesy.data.get("ghost", "k").then(done("notinstalled"), done("notinstalled"));
ytimesy.data.call("idle-plugin", "x", {}).then(done("callblocked"), done("callblocked"));`,
		),
	],
];

const PANEL_KEY = "pr-panel:prs";
const frameSelector = (key: string) =>
	`iframe[data-mod-slot="${key}"][data-mod-loaded="true"]`;

/** A status item's text (the mod's own line, set from its frame). */
const statusText = (app: Desktop, key: string) =>
	app.c.eval<string>(
		`document.querySelector('.mod-status-item[data-mod-slot=${JSON.stringify(key)}]')?.textContent ?? ''`,
		false,
	);
const statusHas = (app: Desktop, key: string, text: string) => async () => {
	const seen = await statusText(app, key);
	if (process.env.E2E_DEBUG) console.log(`[status ${key}] ${seen}`);
	return seen.includes(text);
};

async function openModTab(app: Desktop, key: string) {
	await app.c.eval(
		`(() => { const b = document.querySelector('[data-mod-tab=${JSON.stringify(key)}] button'); if (document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true') document.querySelector('.workspace-inspector-toggle')?.click(); b?.click(); })()`,
		false,
	);
	await waitUntil(() => modLoaded(app, key), `the mod tab ${key}`, 20_000);
}

const pluginState = (app: Desktop, folder: string) =>
	app.c.eval<string | null>(
		`window.ytimesyDesktop.mods.read().then(s => (s.plugins || []).find(p => p.folder === ${JSON.stringify(folder)})?.state ?? null)`,
	);
const stored = (app: Desktop, plugin: string, key: string) =>
	app.c.eval<{ ok: boolean; value: unknown } | null>(
		`window.ytimesyDesktop.mods.dataGet(${JSON.stringify(plugin)}, ${JSON.stringify(key)})`,
	);
/** The panel's buttons are stacked (28 px high, 4 px apart, 10 px in): the point is where each sits. */
const BUTTONS = ["refresh", "big", "boom", "die"];
const click = (app: Desktop, id: string) =>
	clickInFrameOn(app, frameSelector(PANEL_KEY), `#${id}`, {
		x: 62,
		y: 24 + BUTTONS.indexOf(id) * 32,
	});

async function allowPlugin(app: Desktop, folder: string) {
	await openModsSettings(app);
	const on = await app.c.eval<boolean>(
		"window.ytimesyDesktop.mods.read().then(s => Boolean(s.allowPlugins))",
	);
	if (!on) await clickInMods(app, "allow-plugins");
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('[data-plugin=${JSON.stringify(folder)}] button')) && !document.querySelector('[data-plugin=${JSON.stringify(folder)}] button')?.disabled`,
				false,
			),
		`the ${folder} Allow button`,
	);
	await app.c.eval(
		`[...document.querySelectorAll('[data-plugin=${JSON.stringify(folder)}] button')].find(b => b.textContent === 'Allow').click()`,
		false,
	);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector('[data-plugin-trust=${JSON.stringify(folder)}]'))`,
				false,
			),
		"the full-access prompt",
	);
	await app.c.eval(
		`[...document.querySelectorAll('[data-plugin-trust=${JSON.stringify(folder)}] button')].find(b => b.textContent === 'Allow full access').click()`,
		false,
	);
	await waitUntil(
		async () => (await pluginState(app, folder)) === "running",
		`${folder} to run`,
		30_000,
	);
}

const VAL = "pr-panel:val";
const NOTE = "pr-panel:note";

/** The mods the agent would write, put in the folder as one version (a scripted agent writing 15 files turn by turn is slow on a loaded runner; the one test about a chat writing a plugin writes two). */
async function install(app: Desktop) {
	writeFileSync(SOURCE, say(1));
	const byFolder = new Map<string, Record<string, string>>();
	for (const [path, text] of FILES) {
		const [folder, ...rest] = path.split("/");
		byFolder.set(folder as string, {
			...byFolder.get(folder as string),
			[rest.join("/")]: text,
		});
	}
	for (const [folder, files] of byFolder)
		await app.c.eval(
			`window.ytimesyDesktop.mods.add(${JSON.stringify(folder)}, ${JSON.stringify(files)})`,
		);
	await waitUntil(
		async () => (await pluginState(app, "pr-checks")) === "blocked",
		"the plugin, blocked",
		60_000,
	);
	const chat = await app.startChatInAddedFolder("Show me the panel");
	await app.waitForReply(chat.chatId, "Show me the panel");
	return chat;
}
const REPOS = { repos: ["shop-app"] };
const settled = async (app: Desktop, problems: () => Promise<unknown>) => {
	await delay(300);
	expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	void app;
};

test("a panel gets typed answers instead of data until the plugin is allowed: no capability, unlisted, not installed, not allowed", () =>
	journey(
		context,
		"mods-plugin-data-errors",
		async (app) => {
			const problems = await watchProblems(app);
			await install(app);
			await openModTab(app, "probe-none:p");
			await waitUntil(
				statusHas(app, "probe-none:get", "no-capability"),
				"the capability refusal",
				60_000,
			);
			await openModTab(app, "probe-some:p");
			await waitUntil(
				statusHas(app, "probe-some:callblocked", "plugin-not-allowed"),
				"the typed refusals",
				60_000,
			);
			expect(await statusText(app, "probe-some:unlisted")).toBe(
				"plugin-not-listed",
			);
			expect(await statusText(app, "probe-some:notallowed")).toBe(
				"plugin-not-allowed",
			);
			expect(await statusText(app, "probe-some:notinstalled")).toBe(
				"plugin-not-installed",
			);
			await openModTab(app, PANEL_KEY);
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-allowed"),
				"the not-allowed message in the panel",
				60_000,
			);
			await settled(app, problems);
		},
		REPOS,
	));

test("an allowed plugin's value shows, updates live, the Refresh handler answers, and a reload replays the last value", () =>
	journey(
		context,
		"mods-plugin-data-live",
		async (app) => {
			const problems = await watchProblems(app);
			await install(app);
			await openModTab(app, PANEL_KEY);
			await allowPlugin(app, "pr-checks");
			await closeSettings(app);
			await waitUntil(
				statusHas(app, VAL, `V:{"prs":[{"number":7,"checks":1}]}`),
				"the first value",
				60_000,
			);
			await shot(app, "d-01-first-value");
			writeFileSync(SOURCE, say(2));
			await waitUntil(
				statusHas(app, VAL, `"checks":2`),
				"the live update",
				60_000,
			);
			await shot(app, "d-02-live-update");
			await click(app, "refresh");
			await waitUntil(
				async () => /^A:\{"reads":\d+\}$/.test(await statusText(app, NOTE)),
				"the handler's answer",
				60_000,
			);
			// The panel's file is saved again: it reloads and the plugin, whose source did not change, publishes nothing: the value comes from the replay.
			const folder = await app.c.eval<string>(
				"window.ytimesyDesktop.mods.read().then(s => s.folder)",
			);
			writeFileSync(join(folder, "pr-panel/panel.html"), PANEL("v2"));
			await waitUntil(
				async () =>
					(await statusText(app, NOTE)) === "" &&
					(await statusText(app, VAL)).includes(`"checks":2`),
				"the reloaded panel with the replayed value",
				60_000,
			);
			await settled(app, problems);
		},
		REPOS,
	));

test("a plugin that publishes too much, throws in a handler or crashes does not hang the panel or the app", () =>
	journey(
		context,
		"mods-plugin-data-limits",
		async (app) => {
			const problems = await watchProblems(app);
			const chat = await install(app);
			await openModTab(app, PANEL_KEY);
			await allowPlugin(app, "pr-checks");
			await closeSettings(app);
			await waitUntil(
				statusHas(app, VAL, `"checks":1`),
				"the first value",
				60_000,
			);
			await click(app, "big");
			await waitUntil(
				statusHas(app, NOTE, "larger than"),
				"the oversize refusal",
				60_000,
			);
			expect(
				(await stored(app, "pr-checks", "huge"))?.value ?? null,
			).toBeNull();
			await click(app, "boom");
			await waitUntil(
				statusHas(app, NOTE, "F:plugin-error"),
				"the handler error",
				60_000,
			);
			expect(await statusText(app, VAL)).toContain(`"checks":1`);
			await click(app, "die");
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-running"),
				"the not-running message after the crash",
				60_000,
			);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "failed",
				"the plugin marked failed",
			);
			await shot(app, "d-03-after-crash");
			await app.send("Still with me?");
			await app.waitForReply(chat.chatId, "Still with me?");
			await settled(app, problems);
		},
		REPOS,
	));

test("switching the plugin off and safe mode clear its data, and the panel says why; it comes back with the plugin", () =>
	journey(
		context,
		"mods-plugin-data-off",
		async (app) => {
			const problems = await watchProblems(app);
			await install(app);
			await openModTab(app, PANEL_KEY);
			await allowPlugin(app, "pr-checks");
			await closeSettings(app);
			await waitUntil(
				statusHas(app, VAL, `"checks":1`),
				"the first value",
				60_000,
			);
			await app.c.eval(
				`window.ytimesyDesktop.mods.setModOn('pr-checks', false)`,
			);
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-running"),
				"the not-running message after switching off",
				60_000,
			);
			expect((await stored(app, "pr-checks", "prs"))?.value ?? null).toBeNull();
			await app.c.eval(
				`window.ytimesyDesktop.mods.setModOn('pr-checks', true)`,
			);
			await waitUntil(
				statusHas(app, VAL, `"checks":1`),
				"the value back after switching on",
				60_000,
			);
			await app.c.eval(`window.ytimesyDesktop.mods.setSafeMode(true)`);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "off",
				"safe mode to stop the plugin",
				60_000,
			);
			expect((await stored(app, "pr-checks", "prs"))?.value ?? null).toBeNull();
			await app.c.eval(`window.ytimesyDesktop.mods.setSafeMode(false)`);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "running",
				"the plugin to run again",
				60_000,
			);
			await openModTab(app, PANEL_KEY);
			await waitUntil(
				statusHas(app, VAL, `"checks":1`),
				"the value after safe mode",
				60_000,
			);
			await settled(app, problems);
		},
		REPOS,
	));
