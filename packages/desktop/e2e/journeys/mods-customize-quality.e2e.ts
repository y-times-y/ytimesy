import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { sceneLayerProblems } from "../../../../src/domain/mod-scene-check";
import {
	SHADER_EXAMPLE_FILES,
	SHADER_EXAMPLE_ID,
} from "../../../../src/domain/mod-shader-example";
import { type Desktop, journey, type ModelRequest } from "../harness";
import {
	askCustomize,
	openModsSettings,
	sceneLayers,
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

// The Customize chat is free: it may finish without a look, a big visual change
// is not critiqued, the old setting "Review big visual changes twice" is gone,
// and `inspect` tells it what is on the page so it can clear what hides its work.

type Step = { tool: { name: string; input: unknown } } | { text: string };
type Move = Step | ((request: ModelRequest) => Step);
type Scenario = {
	readonly ask: string;
	readonly steps: Move[];
	readonly requests: (ModelRequest & { toolsSince: number })[];
};

const write = (path: string, content: string): Step => ({
	tool: { name: "write", input: { path, content } },
});
const look = (screens: string[] = ["chat"]): Step => ({
	tool: { name: "look", input: { screens } },
});
const done = (text = "Done."): Step => ({ text });
const inspect = (input: object): Step => ({
	tool: { name: "inspect", input },
});
const scenario = (ask: string, steps: Move[]): Scenario => ({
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
		const move = active.steps.shift() ?? { text: "Done." };
		return typeof move === "function" ? move(request) : move;
	};
}

/** Everything the agent was told over the turn (the app's notices included): each request holds the whole conversation, so the last one has it all. */
const told = (s: Scenario) => s.requests.at(-1)?.allUserText ?? "";
const GATES =
	/three concrete visual flaws|did not look at the result|Not finished|cannot finish/;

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

test("a theme finishes with no look and no critique: the turn ends kept after one write", () =>
	journey(context, "mods-customize-quality-a", async (app) => {
		const problems = await watchProblems(app);
		const theme = scenario("Make it a calm night theme", [
			write("styles/night.css", THEME("#6cc4b8")),
			done("Done: a calm night theme."),
		]);
		scriptAgent(app, [theme]);
		await ask(app, theme, true);

		// No refusal, no critique, no second round: write, then done.
		expect(told(theme)).not.toMatch(GATES);
		expect(theme.requests).toHaveLength(2);
		expect(await reviewOutcome(app)).toBe("kept");
		await shot(app, "customize-quality-a");
		await keepReview(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("the review switch is gone from Settings, and inspect shows the opaque layer over the sidebar, which the agent then clears", () =>
	journey(context, "mods-customize-quality-b", async (app) => {
		const problems = await watchProblems(app);
		const SEED = '[data-slot="sidebar"] { background: #123456 !important; }\n';
		const CLEAR =
			'[data-slot="sidebar"] { background: transparent !important; }\n';
		const seed = scenario("Paint the sidebar navy", [
			write("styles/sidebar.css", SEED),
			// Where the sidebar is: the sidebar screen opens it first.
			inspect({ point: { x: 40, y: 300 }, screen: "sidebar" }),
			(request) =>
				request.lastToolResult.includes("OPAQUE LAYER") &&
				request.lastToolResult.includes('data-slot="sidebar"')
					? write("styles/sidebar.css", CLEAR)
					: done("The inspect answer did not name the sidebar layer."),
			done("Cleared the layer over the scene."),
		]);
		const mapped = scenario("Show me the app map", [
			inspect({}),
			done("Mapped."),
		]);
		scriptAgent(app, [seed, mapped]);
		await ask(app, seed, true);

		const answer = seed.requests
			.map((request) => request.lastToolResult)
			.find((text) => text.startsWith("Elements at (40, 300)"));
		expect(answer).toBeDefined();
		// The stack, top to bottom, with the sidebar's own opaque paint.
		expect(answer).toContain('[data-slot="sidebar"]');
		expect(answer).toContain("OPAQUE LAYER: rgba(18, 52, 86, 1)");
		expect(answer).toMatch(/The topmost is \d+\./);
		// The agent cleared it, and the page shows it.
		expect(told(seed)).not.toMatch(GATES);
		await waitUntil(
			async () =>
				(await app.c.eval<string>(
					"getComputedStyle(document.querySelector('[data-slot=sidebar]')).backgroundColor",
					false,
				)) === "rgba(0, 0, 0, 0)",
			"the sidebar's layer to be see-through",
		);
		await keepReview(app);

		// The app map names the regions, selectors and tokens.
		await ask(app, mapped, false);
		const map = mapped.requests.find((request) =>
			request.lastToolResult.startsWith("App map"),
		)?.lastToolResult;
		for (const words of [
			"sidebar:",
			"sidebar nav items:",
			"--app-sidebar-bg",
			"--list-text-secondary",
			".workspace-main",
		])
			expect(map, words).toContain(words);

		// The old setting is gone: no row, nothing in the snapshot.
		await openModsSettings(app);
		expect(
			await app.c.eval<boolean>(
				"document.querySelector('[data-mods=review-big-changes]') === null",
				false,
			),
		).toBe(true);
		expect(
			await app.c.eval<boolean>(
				"window.ytimesyDesktop.mods.read().then(s => !('reviewBigChanges' in s))",
			),
		).toBe(true);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("the example scene background, written by the agent, draws behind the app, the page has no errors, and the page is not broken", () =>
	journey(context, "mods-customize-quality-c", async (app) => {
		const problems = await watchProblems(app);
		const files = SHADER_EXAMPLE_FILES;
		const scene = scenario("Give it a deep sea scene", [
			write(`${SHADER_EXAMPLE_ID}/mod.json`, files["mod.json"] ?? ""),
			write(`${SHADER_EXAMPLE_ID}/scene.html`, files["scene.html"] ?? ""),
			write(`${SHADER_EXAMPLE_ID}/theme.css`, files["theme.css"] ?? ""),
			done("Done."),
		]);
		scriptAgent(app, [scene]);
		await ask(app, scene, true);

		expect(await reviewOutcome(app)).toBe("kept");
		// The self-check ran on the page with the scene and the theme; it found nothing broken.
		expect(told(scene)).not.toMatch(/\[(errors|visible|control)\]/);
		expect(told(scene)).not.toMatch(GATES);

		await waitUntil(
			() =>
				app.c.eval<boolean>(
					"Boolean(document.querySelector('.mod-background iframe[data-mod-loaded=true]'))",
					false,
				),
			"the scene background to load",
		);
		// The scene must read at a glance: wait for it to draw, then measure the
		// page behind the chat. A near-flat or faint scene (a spread of a few
		// luminance steps, a grey wash) fails; so does one that never draws.
		const pictureOfThePage =
			process.platform === "darwin" && !process.env.E2E_FRAME_STYLES;
		if (pictureOfThePage) {
			// A Mac: look at the picture of the page behind the chat. A near-flat or
			// faint scene (a spread of a few luminance steps, a grey wash) fails.
			const reads = (m: Awaited<ReturnType<typeof sceneMetrics>>) =>
				m.spread >= SCENE_MIN_SPREAD &&
				m.saturation >= SCENE_MIN_SATURATION &&
				m.distinct >= SCENE_MIN_COLOURS;
			const began = Date.now();
			let paint = await sceneMetrics(app);
			while (!reads(paint) && Date.now() - began < 25_000) {
				await delay(1000);
				paint = await sceneMetrics(app);
			}
			await shot(app, "customize-quality-scene");
			console.error(`[e2e] scene background: ${JSON.stringify(paint)}`);
			expect(paint.spread).toBeGreaterThanOrEqual(SCENE_MIN_SPREAD);
			expect(paint.saturation).toBeGreaterThanOrEqual(SCENE_MIN_SATURATION);
			expect(paint.distinct).toBeGreaterThanOrEqual(SCENE_MIN_COLOURS);
			expect(paint.blueOverRed).toBeGreaterThan(8);
		} else {
			// Linux under xvfb: a screenshot of a sandboxed frame stays pending there
			// (inline-html-pages measured the same), so read the scene's layers from
			// inside its frame: the deep-sea gradient stops, the depth overlay and a
			// canvas that has drawn light and particles. The picture is checked on the Mac.
			let found: string[] = ["the scene frame was not reachable"];
			const began = Date.now();
			while (found.length > 0 && Date.now() - began < 30_000) {
				const layers = await sceneLayers(app);
				if (layers) found = sceneLayerProblems(layers);
				if (found.length > 0) await delay(500);
			}
			console.error(`[e2e] scene layers: ${found.join("; ") || "all drawn"}`);
			expect(found).toEqual([]);
		}

		await keepReview(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
