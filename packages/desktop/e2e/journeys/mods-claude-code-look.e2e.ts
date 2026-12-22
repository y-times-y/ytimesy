import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";
import { waitUntil, watchProblems } from "../mods";

const context = inject("e2e");

// The Claude Code route sees its own changes to the app as the builder loop
// does: `look` returns a picture, `inspect` returns what the page has as text,
// a write carries the self-check's findings as information, and finishing is
// never refused (there is no Stop hook). Same freedom as mods-customize-quality
// and mods-self-check, on the Claude Code route; no pixel capture here, so the
// proof is what the CLI side received (the image's bytes, the notices).

type Step = { tool: { name: string; input: unknown } } | { text: string };
type Scenario = {
	readonly ask: string;
	readonly steps: Step[];
	readonly requests: (ModelRequest & { toolsSince: number })[];
};

const write = (path: string, content: string): Step => ({
	tool: { name: "app_customize", input: { action: "write", path, content } },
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

/** The fake CLI's requests carry the whole conversation: the newest ask in it picks the scenario. */
function scriptAgent(app: Desktop, scenarios: Scenario[]) {
	app.model.script = (request) => {
		const active = [...scenarios]
			.reverse()
			.find((candidate) => request.allUserText.includes(candidate.ask));
		if (!active) return undefined;
		active.requests.push(request);
		const step = active.steps.shift() ?? { text: "Done." };
		console.error(
			`[e2e] ${active.ask}: tools=${request.toolsSince} last=${request.lastToolResult.slice(0, 90).replace(/\s+/g, " ")} user=${request.lastUser.slice(-80).replace(/\s+/g, " ")} -> ${"tool" in step ? step.tool.name : step.text}`,
		);
		return step;
	};
}

/** Everything the CLI's model was told over the turn (tool results and the Stop hook's reasons). */
const told = (s: Scenario) => s.requests.at(-1)?.allUserText ?? "";
const results = (s: Scenario) =>
	s.requests.map((request) => request.lastToolResult).join("\n");
const GATES =
	/three concrete visual flaws|did not look at the result|Not finished|cannot finish/;
const inspect = (input: object): Step => ({
	tool: { name: "inspect", input },
});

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

async function run(app: Desktop, s: Scenario) {
	const { chatId } = await app.startChat(s.ask, { source: "claude-code" });
	await waitUntil(
		async () => s.requests.length > 0,
		`the CLI to ask the model for "${s.ask}"`,
		60_000,
	);
	await app.waitForState(chatId, "idle", 150_000);
	await delay(800);
	return chatId;
}

const reviewOutcome = (app: Desktop) =>
	app.c.eval<string | null>(
		"document.querySelector('[data-mods=review]')?.getAttribute('data-outcome') ?? null",
		false,
	);

test("Claude Code: a theme finishes with no look and no critique, inspect returns the app map as text, and the turn ends kept", () =>
	journey(
		context,
		"mods-claude-code-look-a",
		async (app) => {
			await app.addProjectFromFolder();
			const problems = await watchProblems(app);
			const theme = scenario("Make it a calm night theme", [
				write("styles/night.css", THEME("#6cc4b8")),
				inspect({}),
				inspect({ point: { x: 40, y: 300 }, screen: "sidebar" }),
				done("Done: a calm night theme."),
			]);
			scriptAgent(app, [theme]);
			await run(app, theme);

			// Nothing sent the CLI back: no refusal, no critique, no Stop hook.
			expect(told(theme)).not.toMatch(GATES);
			// inspect answered from the page, as text.
			expect(results(theme)).toContain("App map");
			expect(results(theme)).toContain("--app-sidebar-bg");
			expect(results(theme)).toMatch(/Elements at \(40, 300\)/);
			expect(await reviewOutcome(app)).toBe("kept");
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["look-app"], claudeCode: true },
	));

test("Claude Code: a small tweak finishes after one look, and look still returns an image", () =>
	journey(
		context,
		"mods-claude-code-look-b",
		async (app) => {
			await app.addProjectFromFolder();
			const tweak = scenario("Make the accent teal", [
				write("styles/accent.css", ":root { --app-accent: #6cc4b8; }\n"),
				look(),
				done("Done."),
			]);
			scriptAgent(app, [tweak]);
			await run(app, tweak);
			expect(told(tweak)).not.toMatch(GATES);
			// The picture reached the CLI side: an image part with bytes, not text.
			expect(results(tweak)).toMatch(/\[image image\/jpeg \d{4,} base64/);
			expect(await reviewOutcome(app)).toBe("kept");
		},
		{ repos: ["look-app"], claudeCode: true },
	));

test("Claude Code: white text on white is reported with the write, the CLI fixes it before finishing, and the turn ends kept", () =>
	journey(
		context,
		"mods-claude-code-look-c",
		async (app) => {
			await app.addProjectFromFolder();
			const white = scenario("Make every text white", [
				write(
					"styles/white.css",
					"body, body * { color: #fff !important; background-color: #fff !important; }\n",
				),
				write("styles/white.css", '[data-slot="messages"] { color: #fff; }\n'),
				look(),
				done("Fixed: only the messages are white now."),
			]);
			scriptAgent(app, [white]);
			await run(app, white);
			// The finding came back with the write itself, and the fix followed it.
			expect(results(white)).toContain("Self-check found");
			expect(told(white)).not.toMatch(GATES);
			expect(await reviewOutcome(app)).toBe("kept");
		},
		{ repos: ["look-app"], claudeCode: true },
	));

test("Claude Code: a sidebar change made with the sidebar closed is pictured with it open, for the agent and on the person's card", () =>
	journey(
		context,
		"mods-claude-code-look-d",
		async (app) => {
			await app.addProjectFromFolder();
			const art = scenario("Give the sidebar a red scene", [
				write(
					"styles/scene.css",
					'[data-slot="sidebar"] { background-image: linear-gradient(rgb(200, 0, 0), rgb(200, 0, 0)); }\n',
				),
				{ tool: { name: "look", input: {} } },
				done("Done."),
			]);
			scriptAgent(app, [art]);
			// The composer opens a new chat from the sidebar, so it is closed as the turn starts.
			const { chatId } = await app.startChat(art.ask, {
				source: "claude-code",
			});
			await app.c.eval(
				"document.documentElement.dataset.sidebar === 'open' && document.querySelector('.sidebar-brand-toggle')?.click()",
				false,
			);
			await app.waitForState(chatId, "idle", 150_000);
			await waitUntil(
				async () => (await reviewOutcome(app)) === "kept",
				"the review card",
			);
			expect(results(art)).toContain(
				"Pictures: sidebar, with your change; sidebar, without your change.",
			);
			// The card's pictures, read near the left edge, half way down: red after, not before.
			const reds = await app.c.eval<boolean[]>(
				`(async () => {
					const out = [];
					for (const img of document.querySelectorAll('[data-mods=review] img')) {
						await img.decode();
						const canvas = document.createElement('canvas');
						canvas.width = img.naturalWidth;
						canvas.height = img.naturalHeight;
						const context = canvas.getContext('2d');
						context.drawImage(img, 0, 0);
						const [r, g] = context.getImageData(Math.round(canvas.width * 0.01), Math.round(canvas.height * 0.7), 1, 1).data;
						out.push(r > 120 && g < 60);
					}
					return out;
				})()`,
				true,
			);
			expect(reds, "before, after").toEqual([false, true]);
			// The person's own sidebar was never opened for it.
			expect(
				await app.c.eval<string>(
					"document.documentElement.dataset.sidebar",
					false,
				),
			).toBe("closed");
		},
		{ repos: ["look-app"], claudeCode: true },
	));
