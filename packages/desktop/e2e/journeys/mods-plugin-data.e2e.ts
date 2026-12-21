import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	askCustomize,
	clickInFrameOn,
	clickInMods,
	closeSettings,
	modLoaded,
	openModsSettings,
	shot,
	useKeyModelHere,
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
	await clickInMods(app, "allow-plugins");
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

test("a panel shows a plugin's live data: typed errors until allowed, live updates, replay on reload, Refresh, limits, off and safe mode clear it, and a crash leaves the app fine", () =>
	journey(
		context,
		"mods-plugin-data",
		async (app) => {
			const problems = await watchProblems(app);
			writeFileSync(SOURCE, say(1));
			const ask = "Add a panel with the live checks of the open pull requests";
			const done =
				"Done: a plugin and a panel. Allow the plugin in Settings, Mods.";
			app.model.script = (request) => {
				if (!request.lastUser.includes(ask)) return undefined;
				const next = FILES[request.toolsSince];
				return next
					? {
							tool: {
								name: "write",
								input: { path: next[0], content: next[1] },
							},
						}
					: { text: done };
			};
			await useKeyModelHere(app);
			await openModsSettings(app);
			await askCustomize(app, ask);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes(${JSON.stringify(done)})`,
						false,
					),
				"the agent's answer",
				90_000,
			);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "blocked",
				"the plugin, blocked",
			);
			await closeSettings(app);
			const chat = await app.startChatInAddedFolder("Show me the panel");
			await app.waitForReply(chat.chatId, "Show me the panel");

			// (b) Refusals are typed answers the panel can show: no data, no hang.
			await openModTab(app, "probe-none:p");
			await waitUntil(
				statusHas(app, "probe-none:get", "no-capability"),
				"the capability refusal",
			);
			await openModTab(app, "probe-some:p");
			await waitUntil(
				statusHas(app, "probe-some:callblocked", "plugin-not-allowed"),
				"the typed refusals",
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

			// The panel before the plugin is allowed: the reason, not a blank.
			await openModTab(app, PANEL_KEY);
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-allowed"),
				"the not-allowed message in the panel",
			);

			// (a) Allowed: the value shows, then updates live.
			await allowPlugin(app, "pr-checks");
			await closeSettings(app);
			await waitUntil(
				statusHas(app, VAL, `V:{"prs":[{"number":7,"checks":1}]}`),
				"the first value",
			);
			await shot(app, "d-01-first-value");
			writeFileSync(SOURCE, say(2));
			await waitUntil(
				statusHas(app, VAL, `"checks":2`),
				"the live update",
				15_000,
			);
			await shot(app, "d-02-live-update");

			// (d) Refresh calls the plugin's handler and shows its answer.
			await click(app, "refresh");
			await waitUntil(
				async () => /^A:\{"reads":\d+\}$/.test(await statusText(app, NOTE)),
				"the handler's answer",
			);

			// Reload: the panel's file is saved again; the last value is replayed (the source did not change, so the plugin does not publish it again).
			const folder = await app.c.eval<string>(
				"window.ytimesyDesktop.mods.read().then(s => s.folder)",
			);
			writeFileSync(join(folder, "pr-panel/panel.html"), PANEL("v2"));
			await waitUntil(
				async () =>
					(await statusText(app, NOTE)) === "" &&
					(await statusText(app, VAL)).includes(`"checks":2`),
				"the reloaded panel with the replayed value",
				20_000,
			);

			// (e) A hostile or broken plugin: oversized data, a throwing handler. The panel and the app keep going.
			await openModTab(app, PANEL_KEY);
			await click(app, "big");
			await waitUntil(
				statusHas(app, NOTE, "larger than"),
				"the oversize refusal",
			);
			expect(
				(await stored(app, "pr-checks", "huge"))?.value ?? null,
			).toBeNull();
			await click(app, "boom");
			await waitUntil(
				statusHas(app, NOTE, "F:plugin-error"),
				"the handler error",
			);
			expect(await statusText(app, VAL)).toContain(`"checks":2`);

			// (c) Switching the plugin off clears the data, and the panel says why.
			await app.c.eval(
				`window.ytimesyDesktop.mods.setModOn('pr-checks', false)`,
			);
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-running"),
				"the not-running message after switching off",
			);
			expect((await stored(app, "pr-checks", "prs"))?.value ?? null).toBeNull();
			await app.c.eval(
				`window.ytimesyDesktop.mods.setModOn('pr-checks', true)`,
			);
			await waitUntil(
				statusHas(app, VAL, `"checks":2`),
				"the value back after switching on",
				20_000,
			);

			// Safe mode clears it too, and it comes back with the plugin.
			await app.c.eval(`window.ytimesyDesktop.mods.setSafeMode(true)`);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "off",
				"safe mode to stop the plugin",
			);
			expect((await stored(app, "pr-checks", "prs"))?.value ?? null).toBeNull();
			await app.c.eval(`window.ytimesyDesktop.mods.setSafeMode(false)`);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "running",
				"the plugin to run again",
				30_000,
			);
			await openModTab(app, PANEL_KEY);
			await waitUntil(
				statusHas(app, VAL, `"checks":2`),
				"the value after safe mode",
				20_000,
			);

			// (e) A crash in the plugin: the panel says it is not running, the app keeps working.
			await click(app, "die");
			await waitUntil(
				statusHas(app, VAL, "E:plugin-not-running"),
				"the not-running message after the crash",
				20_000,
			);
			await waitUntil(
				async () => (await pluginState(app, "pr-checks")) === "failed",
				"the plugin marked failed",
			);
			await shot(app, "d-03-after-crash");
			await app.send("Still with me?");
			await app.waitForReply(chat.chatId, "Still with me?");
			await delay(300);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
