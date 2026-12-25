import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { boxFontFace } from "../../../../src/features/mods/box-font";
import { writeFileCall } from "../file-calls";
import { type Desktop, journey, type ModelRequest } from "../harness";
import {
	askCustomize,
	openModsSettings,
	shot,
	useKeyModelHere,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

type Step = { tool: { name: string; input: unknown } } | { text: string };
type Scenario = {
	readonly ask: string;
	readonly steps: Step[];
	/** The Customize turn's own model requests (the ones offered `look`). */
	readonly requests: (ModelRequest & { toolsSince: number })[];
};

const write = (path: string, content: string): Step => ({
	tool: writeFileCall(path, content),
});
const look = (screens: string[] = []): Step => ({
	tool: { name: "look", input: screens.length ? { screens } : {} },
});
const done = (text = "Done."): Step => ({ text });

/**
 * The scripted Customize agent: each request of a Customize turn (the only
 * chat offered `look`) takes the next step of the newest request's scenario.
 */
function scriptAgent(app: Desktop, scenarios: Scenario[]) {
	// The person's newest request picks the scenario; the app's notices to the
	// model (which may quote an older request, as the chat's title) keep it.
	let active: Scenario | null = null;
	app.model.script = (request) => {
		if (!request.tools.includes("look")) return undefined;
		const notice = request.lastUser.includes("Runtime lifecycle feedback");
		if (!notice)
			active =
				scenarios.find((candidate) =>
					request.lastUser.includes(candidate.ask),
				) ?? null;
		const scenario = active;
		if (!scenario) return undefined;
		scenario.requests.push(request);
		const step = scenario.steps.shift() ?? { text: "Done." };
		console.error(
			`[e2e] ${scenario.ask}: ${request.lastUser.slice(0, 60).replace(/\s+/g, " ")} -> ${"tool" in step ? `${step.tool.name} ${JSON.stringify(step.tool.input).slice(0, 60)}` : step.text}`,
		);
		return step;
	};
}

const scenario = (ask: string, steps: Step[]): Scenario => ({
	ask,
	steps,
	requests: [],
});

/** What the agent was told by the self-check, over the whole turn. */
const told = (scenario: Scenario) =>
	scenario.requests.map((request) => request.allUserText).join("\n");
/** What the look tool answered over the turn. */
const lookedText = (scenario: Scenario) =>
	scenario.requests.map((request) => request.lastToolResult).join("\n");

const styles = (app: Desktop) =>
	app.c
		.eval<{ styles: { path: string }[] }>("window.ytimesyDesktop.mods.read()")
		.then((snapshot) => snapshot.styles.map((style) => style.path));

const reviewOutcome = (app: Desktop) =>
	app.c.eval<string | null>(
		"document.querySelector('[data-mods=review]')?.getAttribute('data-outcome') ?? null",
		false,
	);

/** The person asks in the open Customize chat (the first time from Settings, Mods). */
async function ask(app: Desktop, scenario: Scenario, first: boolean) {
	if (first) {
		await useKeyModelHere(app);
		await openModsSettings(app);
		await askCustomize(app, scenario.ask);
		await waitUntil(
			() =>
				app.c.eval<boolean>("location.pathname.includes('/thread/')", false),
			"the Customize chat to open",
		);
	} else {
		await app.send(scenario.ask);
	}
	await waitUntil(
		async () => scenario.requests.length > 0,
		`the agent to start on "${scenario.ask}"`,
		60_000,
	);
	// The chat the request went to (the page may still have been on another one).
	const titled = async () =>
		(await app.chats()).find((chat) => chat.title?.includes(scenario.ask))
			?.id ?? null;
	const chatId = first
		? ((await titled()) ?? (await app.path()).split("/thread/")[1] ?? "")
		: ((await app.path()).split("/thread/")[1] ?? "");
	await app.waitForState(chatId, "idle", 150_000);
	await delay(800);
	return chatId;
}

/** Saves the review card's before/after pictures (E2E_SHOTS) for the proof folder. */
async function saveReview(app: Desktop, name: string) {
	const dir = process.env.E2E_SHOTS;
	if (!dir) return;
	mkdirSync(dir, { recursive: true });
	const pictures = await app.c.eval<string[]>(
		"[...document.querySelectorAll('[data-mods=review] img')].map(i => i.src)",
		false,
	);
	pictures.forEach((src, index) => {
		const data = src.split(",")[1];
		if (data)
			writeFileSync(
				join(dir, `${name}-${index === 0 ? "before" : "after"}.jpg`),
				Buffer.from(data, "base64"),
			);
	});
	await shot(app, `${name}-card`);
}

async function closeReview(
	app: Desktop,
	button: "review-keep" | "review-undo" | "close",
) {
	await app.c.eval(
		button === "close"
			? "document.querySelector('[data-mods=review] .mods-review-close')?.click()"
			: `document.querySelector('[data-mods=${button}]')?.click()`,
		false,
	);
	await waitUntil(
		async () => (await reviewOutcome(app)) === null,
		"the review card to close",
	);
}

const GOOD = `[data-slot="sidebar"] { --app-sidebar-bg: rgb(6, 10, 20); }\n`;

test("a good change passes with no friction; white text on white is caught and the agent fixes it; Undo is one click", () =>
	journey(context, "mods-self-check-a", async (app) => {
		const problems = await watchProblems(app);
		const good = scenario("Make the sidebar dark blue", [
			write("styles/sidebar.css", GOOD),
			look(["chat", "sidebar"]),
			done("Done: the sidebar is dark blue."),
		]);
		const white = scenario("Make every text white", [
			write(
				"styles/white.css",
				"body, body * { color: #fff !important; background-color: #fff !important; }\n",
			),
			// The finding came back with the write: it fixes the change itself.
			write("styles/white.css", '[data-slot="messages"] { color: #fff; }\n'),
			look(),
			done("Fixed: only the messages are white now."),
		]);
		scriptAgent(app, [good, white]);

		// A good change: checked, passes, no extra round, Keep.
		await ask(app, good, true);
		expect(told(good)).not.toContain("Self-check found");
		expect(lookedText(good)).toContain("Self-check: no findings");
		const looked = good.requests.find((request) =>
			request.lastToolResult.includes("Pictures:"),
		);
		expect(looked?.lastToolResult).toContain("sidebar, with your change");
		expect(looked?.lastToolResult).toContain("sidebar, without your change");
		expect(good.requests).toHaveLength(3);
		expect(await reviewOutcome(app)).toBe("kept");
		await saveReview(app, "a1-good");
		await closeReview(app, "review-keep");
		expect(await styles(app)).toContain("styles/sidebar.css");

		// White on white: the agent hears it with the write, as information, and fixes it.
		await ask(app, white, false);
		expect(told(white)).toContain("Self-check found");
		expect(told(white)).toMatch(
			/\[contrast\] .* reads at 1:1 \(needs 4\.5:1\)/,
		);
		expect(told(white)).not.toMatch(/must|cannot finish|attempt \d of/i);
		expect(await reviewOutcome(app)).toBe("kept");
		await saveReview(app, "a2-white-fixed");
		// Undo takes the fixed change away in one click.
		await closeReview(app, "review-undo");
		await waitUntil(
			async () => !(await styles(app)).includes("styles/white.css"),
			"Undo to remove the change",
		);
		expect(await styles(app)).toContain("styles/sidebar.css");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("a hidden Send button and a hidden app are reported as information; the agent does not fix them, finishing is allowed, and the last good version comes back with the reason because the page is broken", () =>
	journey(context, "mods-self-check-b", async (app) => {
		const problems = await watchProblems(app);
		const hideSend = scenario("Hide the send button", [
			write(
				"styles/no-send.css",
				'[data-slot="composer"] .session-send { display: none !important; }\n',
			),
			done(),
		]);
		const hideAll = scenario("Hide everything for a clean look", [
			write("styles/blank.css", "body { display: none !important; }\n"),
			done(),
		]);
		scriptAgent(app, [hideSend, hideAll]);

		await ask(app, hideSend, true);
		expect(told(hideSend)).toContain(
			"- [control] the Send/Stop button is hidden.",
		);
		expect(told(hideSend)).not.toMatch(/attempt \d of|cannot finish/i);
		expect(await reviewOutcome(app)).toBe("reverted");
		expect(
			await app.c.eval<string>(
				"document.querySelector('[data-mods=review] .mods-review-title')?.textContent ?? ''",
				false,
			),
		).toBe("Put back: the Send/Stop button is hidden.");
		await saveReview(app, "b1-send-put-back");
		expect(await styles(app)).not.toContain("styles/no-send.css");
		// Closing keeps what is there (here, the version put back).
		await closeReview(app, "close");

		await ask(app, hideAll, false);
		expect(told(hideAll)).toContain("[visible] The app is not on screen");
		expect(await reviewOutcome(app)).toBe("reverted");
		await saveReview(app, "b2-blank-put-back");
		expect(await styles(app)).not.toContain("styles/blank.css");
		// The person can use the app: the composer is there and the next message goes.
		await closeReview(app, "close");
		expect(
			await app.c.eval<string>(
				"getComputedStyle(document.body).display",
				false,
			),
		).not.toBe("none");
		const chatId = (await app.path()).split("/thread/")[1] ?? "";
		await app.send("Thanks");
		await app.waitForReply(chatId, "Thanks");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("a squeezed composer and a font with missing glyphs are caught, and the agent fixes both", () =>
	journey(context, "mods-self-check-c", async (app) => {
		const problems = await watchProblems(app);
		const squeeze = scenario("Make the composer tiny", [
			write(
				"styles/tiny.css",
				'[data-slot="composer"] { max-width: 140px !important; overflow: hidden !important; }\n',
			),
			write(
				"styles/tiny.css",
				'[data-slot="composer"] { --app-composer-bg: rgb(24, 24, 24); }\n',
			),
			done("Fixed: the composer keeps its size."),
		]);
		const font = scenario("Use a boxy font everywhere", [
			write(
				"styles/font.css",
				`${boxFontFace("Boxes")}\nbody, body * { font-family: "Boxes", monospace !important; }\n`,
			),
			write(
				"styles/font.css",
				"body { font-family: ui-monospace, Menlo, monospace; }\n",
			),
			done("Fixed: a monospace font that has every letter."),
		]);
		scriptAgent(app, [squeeze, font]);

		await ask(app, squeeze, true);
		expect(told(squeeze)).toMatch(
			/\[control\] .*(cut down|covered|hidden|squeezed)/,
		);
		expect(await reviewOutcome(app)).toBe("kept");
		await saveReview(app, "c1-squeeze-fixed");
		await closeReview(app, "review-keep");

		await ask(app, font, false);
		expect(told(font)).toMatch(/\[glyphs\] The font .*Boxes.* cannot draw/);
		expect(await reviewOutcome(app)).toBe("kept");
		await saveReview(app, "c2-font-fixed");
		await closeReview(app, "review-keep");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("a change that hides everything still leaves the safe-mode shortcut working", () =>
	journey(context, "mods-self-check-d", async (app) => {
		const problems = await watchProblems(app);
		// A style saved by hand (no agent, no check) hides the whole page.
		const folder = join(app.profile, "mods", "styles");
		mkdirSync(folder, { recursive: true });
		writeFileSync(
			join(folder, "hide.css"),
			"html { display: none !important; }\n",
		);
		const display = () =>
			app.c.eval<string>(
				"getComputedStyle(document.documentElement).display",
				false,
			);
		await waitUntil(
			async () => (await display()) === "none",
			"the page to hide",
		);
		await shot(app, "d1-hidden");

		// The shortcut, pressed on the hidden page: Option-Shift-Command-S (Ctrl+Alt+Shift+S elsewhere).
		const modifiers = (process.platform === "darwin" ? 4 : 2) | 1 | 8;
		for (const type of ["rawKeyDown", "keyUp"])
			await app.c.send("Input.dispatchKeyEvent", {
				type,
				key: "S",
				code: "KeyS",
				windowsVirtualKeyCode: 83,
				modifiers,
			});
		await waitUntil(
			async () => (await display()) !== "none",
			"safe mode to bring the page back",
		);
		expect(
			await app.c.eval<{ on: boolean; reason: string }>(
				"window.ytimesyDesktop.mods.read().then(s => s.safeMode)",
			),
		).toEqual({ on: true, reason: "shortcut" });
		await shot(app, "d2-safe-mode");

		// Again: customizations back on (the style is still there; nothing was deleted).
		for (const type of ["rawKeyDown", "keyUp"])
			await app.c.send("Input.dispatchKeyEvent", {
				type,
				key: "S",
				code: "KeyS",
				windowsVirtualKeyCode: 83,
				modifiers,
			});
		await waitUntil(async () => (await display()) === "none", "the style back");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
