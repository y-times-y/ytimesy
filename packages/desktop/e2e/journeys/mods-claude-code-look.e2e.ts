import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey, type ModelRequest } from "../harness";
import { openModsSettings, waitUntil, watchProblems } from "../mods";

const context = inject("e2e");

// The Claude Code route sees its own changes to the app as the builder loop
// does: `look` returns a picture, a write carries the self-check's findings,
// and the CLI's Stop hook (the fake CLI runs it as the real one does) asks the
// app before the turn may finish. Same checks as mods-customize-quality and
// mods-self-check, on the Claude Code route; no pixel capture here, so the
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
const CRITIQUE = "three concrete visual flaws";
const REFUSAL = "did not look at the result";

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

test("Claude Code: a theme finishing without a look is sent back by the Stop hook, look returns an image, the theme is critiqued twice and ends kept", () =>
	journey(
		context,
		"mods-claude-code-look-a",
		async (app) => {
			await app.addProjectFromFolder();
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
			await run(app, theme);

			const text = told(theme);
			expect(text).toContain(REFUSAL);
			expect(text.indexOf(REFUSAL)).toBeLessThan(text.indexOf(CRITIQUE));
			expect(text.split(CRITIQUE).length - 1).toBe(2);
			// The picture reached the CLI side: an image part with bytes, not text.
			expect(results(theme)).toMatch(/\[image image\/jpeg \d{4,} base64/);
			expect(await reviewOutcome(app)).toBe("kept");
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["look-app"], claudeCode: true },
	));

test("Claude Code: a small tweak finishes after one look with no critique", () =>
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
			expect(told(tweak)).not.toContain(CRITIQUE);
			expect(told(tweak)).not.toContain(REFUSAL);
			expect(await reviewOutcome(app)).toBe("kept");
		},
		{ repos: ["look-app"], claudeCode: true },
	));

test("Claude Code: with 'Review big visual changes twice' off a theme is not critiqued, and the look is still required", () =>
	journey(
		context,
		"mods-claude-code-look-d",
		async (app) => {
			await app.addProjectFromFolder();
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
			await app.c.eval(
				"document.querySelector('[data-mods=review-big-changes]')?.click()",
				false,
			);
			await waitUntil(
				async () => (await switchState()) === "unchecked",
				"the switch to turn off",
			);
			const quiet = scenario("Make it a quiet night theme", [
				write("styles/quiet.css", THEME("#6cc4b8")),
				done(),
				look(),
				done("Done."),
			]);
			scriptAgent(app, [quiet]);
			await run(app, quiet);
			expect(told(quiet)).toContain(REFUSAL);
			expect(told(quiet)).not.toContain(CRITIQUE);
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
				done("Done: everything is white."),
				write("styles/white.css", '[data-slot="messages"] { color: #fff; }\n'),
				look(),
				done("Fixed: only the messages are white now."),
			]);
			scriptAgent(app, [white]);
			await run(app, white);
			// The finding came back with the write itself, and the fix followed it.
			expect(results(white)).toContain("Self-check failed");
			expect(told(white)).not.toContain("attempt 3 of 3");
			expect(await reviewOutcome(app)).toBe("kept");
		},
		{ repos: ["look-app"], claudeCode: true },
	));
