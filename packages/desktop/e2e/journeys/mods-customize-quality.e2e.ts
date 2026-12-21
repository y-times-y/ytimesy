import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	SHADER_EXAMPLE_FILES,
	SHADER_EXAMPLE_ID,
} from "../../../../src/domain/mod-shader-example";
import { type Desktop, journey, type ModelRequest } from "../harness";
import {
	askCustomize,
	openModsSettings,
	sceneFrameState,
	sceneMetrics,
	shot,
	useKeyModelHere,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

// A scene that reads (measured on the deep sea example: spread 45, saturation 50); the old faint glow measured a spread under 1.
const SCENE_MIN_SPREAD = 20;
const SCENE_MIN_SATURATION = 25;
const SCENE_MIN_COLOURS = 8;

// The Customize chat must look at its work before it finishes; a big visual
// change (a theme, a new mod) is then critiqued once more; a small tweak is
// not; and the setting "Review big visual changes twice" turns the critique off.

type Step = { tool: { name: string; input: unknown } } | { text: string };
type Scenario = {
	readonly ask: string;
	readonly steps: Step[];
	readonly requests: (ModelRequest & { toolsSince: number })[];
};

const write = (path: string, content: string): Step => ({
	tool: { name: "write", input: { path, content } },
});
const look = (screens: string[] = ["chat"]): Step => ({
	tool: { name: "look", input: { screens } },
});
const done = (text = "Done."): Step => ({ text });
const scenario = (ask: string, steps: Step[]): Scenario => ({
	ask,
	steps,
	requests: [],
});

/** Each request of a Customize turn (the only chat offered `look`) takes the next step. */
function scriptAgent(app: Desktop, scenarios: Scenario[]) {
	let active: Scenario | null = null;
	app.model.script = (request) => {
		if (!request.tools.includes("look")) return undefined;
		if (!request.lastUser.includes("Runtime lifecycle feedback"))
			active =
				scenarios.find((candidate) =>
					request.lastUser.includes(candidate.ask),
				) ?? null;
		if (!active) return undefined;
		active.requests.push(request);
		return active.steps.shift() ?? { text: "Done." };
	};
}

/** Everything the agent was told over the turn (the app's notices included): each request holds the whole conversation, so the last one has it all. */
const told = (s: Scenario) => s.requests.at(-1)?.allUserText ?? "";
const CRITIQUE = "three concrete visual flaws";
const REFUSAL = "did not look at the result";

async function ask(app: Desktop, s: Scenario, first: boolean) {
	if (first) {
		await useKeyModelHere(app);
		await openModsSettings(app);
		await askCustomize(app, s.ask);
		await waitUntil(
			() =>
				app.c.eval<boolean>("location.pathname.includes('/thread/')", false),
			"the Customize chat to open",
		);
	} else await app.send(s.ask);
	await waitUntil(
		async () => s.requests.length > 0,
		`the agent to start on "${s.ask}"`,
		60_000,
	);
	const chatId = (await app.path()).split("/thread/")[1] ?? "";
	await app.waitForState(chatId, "idle", 150_000);
	await delay(800);
}

const reviewOutcome = (app: Desktop) =>
	app.c.eval<string | null>(
		"document.querySelector('[data-mods=review]')?.getAttribute('data-outcome') ?? null",
		false,
	);
async function keepReview(app: Desktop) {
	await app.c.eval(
		"document.querySelector('[data-mods=review-keep]')?.click()",
		false,
	);
	await waitUntil(
		async () => (await reviewOutcome(app)) === null,
		"the review card to close",
	);
}

/** Nine custom properties: sized as a theme, so it is a big change. */
const THEME = (accent: string) =>
	`:root {
	--app-canvas: #0b1220;
	--app-ink: #e8eef5;
	--app-accent: ${accent};
	--app-radius: 8px;
	--app-radius-lg: 12px;
	--app-row-height: 34px;
	--app-font-size: 13px;
	--app-gap: 8px;
	--app-sidebar-bg: #0e1626;
}
`;

test("a turn that finishes without look is sent back; a theme then gets one critique, the fixes get a second, and it ends kept", () =>
	journey(context, "mods-customize-quality-a", async (app) => {
		const problems = await watchProblems(app);
		const theme = scenario("Make it a calm night theme", [
			write("styles/night.css", THEME("#6cc4b8")),
			done("Done: a calm night theme."),
			look(),
			done("It looks right."),
			write("styles/night.css", THEME("#78d0c4")),
			look(),
			done("Fixed the accent."),
			look(),
			done("Done."),
		]);
		scriptAgent(app, [theme]);
		await ask(app, theme, true);

		const text = told(theme);
		// Refused once for want of a look, then asked to critique.
		expect(text).toContain(REFUSAL);
		expect(text.indexOf(REFUSAL)).toBeLessThan(text.indexOf(CRITIQUE));
		expect(text).toContain(CRITIQUE);
		// Two critique rounds, no more.
		expect(text.split(CRITIQUE).length - 1).toBe(2);
		expect(await reviewOutcome(app)).toBe("kept");
		await shot(app, "customize-quality-a");
		await keepReview(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("a small tweak finishes after one look with no critique; with the setting off, a theme does too, and the look is still required", () =>
	journey(context, "mods-customize-quality-b", async (app) => {
		const problems = await watchProblems(app);
		const tweak = scenario("Make the accent teal", [
			write("styles/accent.css", ":root { --app-accent: #6cc4b8; }\n"),
			look(),
			done("Done."),
		]);
		const quiet = scenario("Make it a quiet night theme", [
			write("styles/quiet.css", THEME("#6cc4b8")),
			done(),
			look(),
			done("Done."),
		]);
		scriptAgent(app, [tweak, quiet]);

		await ask(app, tweak, true);
		expect(told(tweak)).not.toContain(CRITIQUE);
		expect(told(tweak)).not.toContain(REFUSAL);
		expect(await reviewOutcome(app)).toBe("kept");
		await keepReview(app);

		// The switch is in Settings, Mods, on by default, and a click turns it off.
		await openModsSettings(app);
		const switchState = () =>
			app.c.eval<string | null>(
				"document.querySelector('[data-mods=review-big-changes]')?.getAttribute('data-state') ?? null",
				false,
			);
		await waitUntil(
			async () => (await switchState()) !== null,
			"the review switch",
		);
		expect(await switchState()).toBe("checked");
		await app.c.eval(
			"document.querySelector('[data-mods=review-big-changes]')?.click()",
			false,
		);
		await waitUntil(
			async () => (await switchState()) === "unchecked",
			"the switch to turn off",
		);
		expect(
			await app.c.eval<boolean>(
				"window.ytimesyDesktop.mods.read().then(s => s.reviewBigChanges)",
			),
		).toBe(false);

		await ask(app, quiet, false);
		expect(told(quiet)).toContain(REFUSAL);
		expect(told(quiet)).not.toContain(CRITIQUE);
		expect(await reviewOutcome(app)).toBe("kept");
		await keepReview(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("the example shader background, written by the agent, draws behind the app, the page has no errors, and the text still passes the self-check", () =>
	journey(context, "mods-customize-quality-c", async (app) => {
		const problems = await watchProblems(app);
		const files = SHADER_EXAMPLE_FILES;
		const scene = scenario("Give it a deep sea scene", [
			write(`${SHADER_EXAMPLE_ID}/mod.json`, files["mod.json"] ?? ""),
			write(`${SHADER_EXAMPLE_ID}/scene.html`, files["scene.html"] ?? ""),
			write(`${SHADER_EXAMPLE_ID}/theme.css`, files["theme.css"] ?? ""),
			look(["chat", "sidebar"]),
			done("Done."),
			look(["chat"]),
			done("Done."),
		]);
		scriptAgent(app, [scene]);
		await ask(app, scene, true);

		expect(await reviewOutcome(app)).toBe("kept");
		// The self-check ran on the page with the scene and the theme: it passes (contrast included).
		const lookResults = scene.requests
			.map((request) => request.lastToolResult)
			.join("\n");
		expect(lookResults).toContain("Self-check passed");
		expect(told(scene)).not.toContain("Self-check failed");
		expect(told(scene)).toContain(CRITIQUE);

		await waitUntil(
			() =>
				app.c.eval<boolean>(
					"Boolean(document.querySelector('.mod-background iframe[data-mod-loaded=true]'))",
					false,
				),
			"the shader background to load",
		);
		console.error(
			`[e2e] scene frame after load: ${await sceneFrameState(app)}`,
		);
		// The scene must read at a glance: wait for it to draw, then measure the
		// page behind the chat. A near-flat or faint scene (a spread of a few
		// luminance steps, a grey wash) fails; so does one that never draws.
		// The signal is the picture itself: the scene's gradient shows at once, its
		// shader and canvas layers (shafts, particles) join when the page gets to
		// draw them, which on a busy runner takes a while. Keep looking until the
		// whole scene reads or the time is up.
		const reads = (m: Awaited<ReturnType<typeof sceneMetrics>>) =>
			m.spread >= SCENE_MIN_SPREAD &&
			m.saturation >= SCENE_MIN_SATURATION &&
			m.distinct >= SCENE_MIN_COLOURS;
		let paint = await sceneMetrics(app);
		const began = Date.now();
		while (!reads(paint) && Date.now() - began < 25_000) {
			console.error(
				`[e2e] scene at ${Math.round((Date.now() - began) / 1000)} s ${JSON.stringify(paint)}`,
			);
			await delay(1000);
			const next = await Promise.race([
				sceneMetrics(app),
				delay(20_000).then(() => null),
			]);
			if (!next) {
				console.error("[e2e] a screenshot of the page got no answer in 20 s");
				break;
			}
			paint = next;
		}
		await shot(app, "customize-quality-shader");
		if (!reads(paint) && process.env.E2E_ARTIFACTS) {
			// The failure artifact's own picture times out on a slow software-GL runner; keep this one.
			const { mkdirSync, writeFileSync } = await import("node:fs");
			mkdirSync(process.env.E2E_ARTIFACTS, { recursive: true });
			const { data } = await app.c.send<{ data: string }>(
				"Page.captureScreenshot",
				{ format: "png" },
			);
			writeFileSync(
				`${process.env.E2E_ARTIFACTS}/scene-not-reading.png`,
				Buffer.from(data, "base64"),
			);
			console.error(
				`[e2e] scene frame at the end: ${await sceneFrameState(app)}`,
			);
			console.error(
				`[e2e] scene covers: ${await app.c.eval<string>(
					`JSON.stringify({ attr: document.documentElement.hasAttribute('data-mod-background'), main: getComputedStyle(document.querySelector('.workspace-main') || document.body).backgroundColor, bodyBg: getComputedStyle(document.body).backgroundColor, top: (() => { const e = document.elementFromPoint(innerWidth * 0.6, innerHeight * 0.5); return e ? e.tagName + '.' + String(e.className).slice(0, 40) : null; })() })`,
					false,
				)}`,
			);
			// Bring the scene to the front: does its frame paint at all?
			await app.c.eval<boolean>(
				"(() => { const e = document.querySelector('.mod-background'); if (e) e.style.zIndex = '99999'; return true; })()",
				false,
			);
			await delay(500);
			const front = await sceneMetrics(app);
			console.error(`[e2e] scene in front: ${JSON.stringify(front)}`);
			const { data: frontPng } = await app.c.send<{ data: string }>(
				"Page.captureScreenshot",
				{ format: "png" },
			);
			writeFileSync(
				`${process.env.E2E_ARTIFACTS}/scene-in-front.png`,
				Buffer.from(frontPng, "base64"),
			);
			console.error(
				`[e2e] scene boxes: ${await app.c.eval<string>(
					`JSON.stringify([...document.querySelectorAll('.mod-background, .mod-background iframe')].map(e => { const r = e.getBoundingClientRect(); const c = getComputedStyle(e); return { tag: e.tagName, w: Math.round(r.width), h: Math.round(r.height), opacity: c.opacity, display: c.display, loaded: e.dataset.modLoaded }; }))`,
					false,
				)}`,
			);
		}
		// With WebGL (a Mac, or Linux with software GL) the shader draws; without
		// it ytimesyShaders.mount paints a plain CSS gradient and the scene's
		// own canvas and gradient layers still draw: the same measure holds.
		const webgl = await app.c.eval<boolean>(
			'Boolean(document.createElement("canvas").getContext("webgl2"))',
			false,
		);
		console.error(
			`[e2e] shader background: ${webgl ? "WebGL" : "fallback"} ${JSON.stringify(paint)}`,
		);
		expect(paint.spread).toBeGreaterThanOrEqual(SCENE_MIN_SPREAD);
		expect(paint.saturation).toBeGreaterThanOrEqual(SCENE_MIN_SATURATION);
		expect(paint.distinct).toBeGreaterThanOrEqual(SCENE_MIN_COLOURS);
		expect(paint.blueOverRed).toBeGreaterThan(8);

		await keepReview(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
