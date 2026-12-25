import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { writeFileCall } from "../file-calls";
import { type Desktop, journey } from "../harness";
import {
	askCustomize,
	closeSettings,
	openModsSettings,
	shot,
	useKeyModelHere,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");
const MARKS = mkdtempSync(join(tmpdir(), "plugin-approval-"));
const mark = (name: string) => join(MARKS, name);

const manifest = (id: string) =>
	JSON.stringify({
		id,
		name: `Plugin ${id}`,
		version: "1.0.0",
		api: 2,
		kind: "plugin",
		node: "plugin.js",
		description: `The ${id} plugin.`,
	});
const code = (id: string, version: string) =>
	`require("node:fs").writeFileSync(${JSON.stringify(mark(`${id}-${version}`))}, String(process.pid));
exports.activate = (y) => { y.data.publish("v", ${JSON.stringify(version)}); y.data.handle("ping", () => "pong"); };`;

type Step = { name: string; input: Record<string, unknown> };
const write = (path: string, content: string): Step =>
	writeFileCall(path, content);
const approve = (folder: string): Step => ({
	name: "app_customize",
	input: { action: "approve_plugin", path: folder },
});

/** The scripted agent: for each request, its tool calls in order, then one line with what the last tool answered. */
function agent(app: Desktop, plans: Record<string, Step[]>) {
	app.model.script = (request) => {
		const ask = Object.keys(plans).find((key) =>
			request.lastUser.includes(key),
		);
		if (!ask) return undefined;
		const step = (plans[ask] as Step[])[request.toolsSince];
		return step
			? { tool: step }
			: { text: `Result: ${request.lastToolResult.slice(0, 200)}` };
	};
}

const cardCount = (app: Desktop) =>
	app.c.eval<number>(
		`document.querySelectorAll('[data-plugin-approval]').length`,
		false,
	);
const pluginState = (app: Desktop, folder: string) =>
	app.c.eval<string | null>(
		`window.ytimesyDesktop.mods.read().then(s => (s.plugins || []).find(p => p.folder === ${JSON.stringify(folder)})?.state ?? null)`,
	);
const reads = (app: Desktop) =>
	app.c.eval<{ auto: boolean; allowed: boolean; cards: string[] }>(
		`window.ytimesyDesktop.mods.read().then(s => ({ auto: Boolean(s.autoApprovePlugins), allowed: Boolean(s.allowPlugins), cards: (s.pluginApprovals || []).map(c => c.folder) }))`,
	);
const answered = (app: Desktop, text: string) => () =>
	app.c.eval<boolean>(
		`document.body.innerText.includes(${JSON.stringify(text)})`,
		false,
	);

/** A real click at the centre of an element (a page script's click() is not one: the card ignores it). */
async function realClick(app: Desktop, selector: string) {
	const at = await app.c.eval<{ x: number; y: number } | null>(
		`(() => { const r = document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect(); return r ? { x: r.x + r.width / 2, y: r.y + r.height / 2 } : null; })()`,
		false,
	);
	if (!at) throw new Error(`Nothing to click: ${selector}`);
	for (const type of ["mouseMoved", "mousePressed", "mouseReleased"])
		await app.c.send("Input.dispatchMouseEvent", {
			type,
			...at,
			button: "left",
			clickCount: 1,
		});
}
const answer = (app: Desktop, which: "approve" | "always" | "decline") =>
	realClick(app, `[data-plugin-approval-answer="${which}"]`);

async function ask(app: Desktop, text: string) {
	await openModsSettings(app);
	await askCustomize(app, text);
}

test("a plugin an agent wrote asks for approval in a card; a script cannot press it; Approve starts the plugin and the agent's turn goes on; rewritten code asks again and Decline leaves it stopped", () =>
	journey(
		context,
		"mods-plugin-approval",
		async (app) => {
			const problems = await watchProblems(app);
			const first = "Add the alpha plugin";
			const change = "Change the alpha plugin";
			agent(app, {
				[first]: [
					write("alpha/mod.json", manifest("alpha")),
					write("alpha/plugin.js", code("alpha", "v1")),
					approve("alpha"),
				],
				[change]: [
					write("alpha/plugin.js", code("alpha", "v2")),
					approve("alpha"),
				],
			});
			await useKeyModelHere(app);
			await ask(app, first);
			await waitUntil(
				() => cardCount(app).then((n) => n === 1),
				"the approval card",
				240_000,
			);
			await shot(app, "e-01-card");
			const text = await app.c.eval<string>(
				`document.querySelector('[data-plugin-approval]').innerText`,
				false,
			);
			expect(text).toContain("Plugin alpha");
			expect(text).toContain("Approve");
			expect(text).toContain("Always approve plugins");
			expect(text).toContain("Decline");
			// Not running, nothing ran.
			expect(await pluginState(app, "alpha")).toBe("blocked");
			expect(existsSync(mark("alpha-v1"))).toBe(false);
			// A page script's click and a made-up id do nothing.
			await app.c.eval(
				`document.querySelector('[data-plugin-approval-answer="approve"]').click()`,
				false,
			);
			await app.c.eval(
				`window.ytimesyDesktop.mods.answerPluginApproval('not-a-real-id', 'approve')`,
			);
			await delay(1500);
			expect(await cardCount(app)).toBe(1);
			expect(await pluginState(app, "alpha")).toBe("blocked");
			expect(existsSync(mark("alpha-v1"))).toBe(false);

			// A real click approves: the plugin starts and the agent's turn goes on.
			await answer(app, "approve");
			await waitUntil(
				async () => existsSync(mark("alpha-v1")),
				"the approved plugin to run",
				60_000,
			);
			await waitUntil(
				answered(app, "Result: "),
				"the agent's turn to go on",
				120_000,
			);
			expect(
				await app.c.eval<string>("document.body.innerText", false),
			).toContain("approved");
			expect(await pluginState(app, "alpha")).toBe("running");
			expect(await cardCount(app)).toBe(0);
			await shot(app, "e-02-approved");

			// The agent changes the approved plugin: it stops, and the card asks again.
			await ask(app, change);
			await waitUntil(
				() => cardCount(app).then((n) => n === 1),
				"the card for the changed plugin",
				240_000,
			);
			expect(await pluginState(app, "alpha")).toBe("blocked");
			expect(existsSync(mark("alpha-v2"))).toBe(false);
			await answer(app, "decline");
			await waitUntil(
				answered(app, "declined"),
				"the agent to be told it was declined",
				120_000,
			);
			expect(await pluginState(app, "alpha")).toBe("blocked");
			expect(existsSync(mark("alpha-v2"))).toBe(false);
			await closeSettings(app);
			await delay(300);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

test("Always approve plugins skips the card for the next plugin, and turning the Settings row off brings the card back", () =>
	journey(
		context,
		"mods-plugin-approval-always",
		async (app) => {
			const problems = await watchProblems(app);
			const one = "Add the beta plugin";
			const two = "Add the gamma plugin";
			const three = "Add the delta plugin";
			agent(app, {
				[one]: [
					write("beta/mod.json", manifest("beta")),
					write("beta/plugin.js", code("beta", "v1")),
					approve("beta"),
				],
				[two]: [
					write("gamma/mod.json", manifest("gamma")),
					write("gamma/plugin.js", code("gamma", "v1")),
					approve("gamma"),
				],
				[three]: [
					write("delta/mod.json", manifest("delta")),
					write("delta/plugin.js", code("delta", "v1")),
					approve("delta"),
				],
			});
			await useKeyModelHere(app);
			expect((await reads(app)).auto).toBe(false);
			await ask(app, one);
			await waitUntil(
				() => cardCount(app).then((n) => n === 1),
				"the first card",
				240_000,
			);
			await answer(app, "always");
			await waitUntil(
				async () => existsSync(mark("beta-v1")),
				"the plugin to run",
				60_000,
			);
			expect((await reads(app)).auto).toBe(true);
			await waitUntil(answered(app, "Result: "), "the turn to go on", 120_000);

			// The next plugin runs without a card.
			await ask(app, two);
			await waitUntil(
				async () => existsSync(mark("gamma-v1")),
				"the second plugin to run without a card",
				240_000,
			);
			expect(await cardCount(app)).toBe(0);
			expect(await pluginState(app, "gamma")).toBe("running");

			// The Settings row shows it and turns it off; the next plugin asks again.
			await openModsSettings(app);
			const row = await app.c.eval<string>(
				`document.querySelector('[data-mods="auto-approve-plugins"]')?.getAttribute('aria-checked') ?? ''`,
				false,
			);
			expect(row).toBe("true");
			await shot(app, "e-03-settings-row");
			await app.c.eval(
				`document.querySelector('[data-mods="auto-approve-plugins"]').click()`,
				false,
			);
			await waitUntil(async () => !(await reads(app)).auto, "the setting off");
			await ask(app, three);
			await waitUntil(
				() => cardCount(app).then((n) => n === 1),
				"the card again",
				240_000,
			);
			expect(existsSync(mark("delta-v1"))).toBe(false);
			expect(await pluginState(app, "delta")).toBe("blocked");
			// The plugins already approved keep running.
			expect(await pluginState(app, "gamma")).toBe("running");
			await answer(app, "decline");
			await waitUntil(
				answered(app, "declined"),
				"the decline to reach the agent",
				120_000,
			);
			await closeSettings(app);
			await delay(300);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
