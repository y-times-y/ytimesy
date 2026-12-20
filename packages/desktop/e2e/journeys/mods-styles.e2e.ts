import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import {
	askCustomize,
	clickInMods,
	closeSettings,
	computed,
	openModsSettings,
	shot,
	useKeyModelHere,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

// Dark enough that the sidebar's grey text still reads at WCAG AA (the self-check holds it to that).
const ASK = "Make the sidebar dark blue and compact";
const STYLE = `:root { --app-row-height: 24px; }
[data-slot="sidebar"] { --app-sidebar-bg: rgb(6, 10, 20); }
`;
const BLUE = "rgb(6, 10, 20)";
/** The built-in sidebar: solid on the web, translucent in the Mac app. */
const BUILT_IN = /^rgba?\(10, 10, 10(, 0.55)?\)$/;
const SIDEBAR = '[data-slot="sidebar"]';

test("a person asks Customize for a style: the agent writes it, it shows live, follows them to the web, safe mode and undo take it away, and nothing goes wrong", () =>
	journey(context, "mods-styles", async (app) => {
		const problems = await watchProblems(app);
		await shot(app, "a-01-before");
		expect(await computed(app, SIDEBAR, "background-color")).toMatch(BUILT_IN);

		// The agent writes one user style, then says it is done.
		app.model.script = (request) =>
			request.lastUser.includes(ASK)
				? request.toolsSince === 0
					? {
							tool: {
								name: "write",
								input: { path: "styles/sidebar.css", content: STYLE },
							},
						}
					: request.toolsSince === 1
						? { tool: { name: "look", input: { screens: ["chat"] } } }
						: { text: "Done: the sidebar is dark blue and compact." }
				: undefined;

		// The person's model (the key's): the Customize chat uses the one they use.
		await useKeyModelHere(app);
		await openModsSettings(app);
		await shot(app, "a-02-customize");
		await askCustomize(app, ASK);
		await waitUntil(
			() =>
				app.c.eval<boolean>("location.pathname.includes('/thread/')", false),
			"the Customize chat to open",
		);
		// Live: the page restyles as the file is saved, with no reload.
		await waitUntil(
			async () => (await computed(app, SIDEBAR, "background-color")) === BLUE,
			"the new style to show",
			60_000,
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`document.body.innerText.includes('Done: the sidebar is dark blue')`,
					false,
				),
			"the agent's answer",
			60_000,
		);
		await app.c.eval(
			"document.documentElement.dataset.sidebar !== 'open' && document.querySelector('.left-sidebar-toggle')?.click()",
			false,
		);
		await delay(500);
		await shot(app, "a-03-live");

		// The turn is one version, named after the request.
		await waitUntil(
			async () =>
				(
					await app.c.eval<{ label: string }[]>(
						"window.ytimesyDesktop.mods.history()",
					)
				).some((entry) => entry.label === `After: ${ASK}`),
			"the turn's version",
		);

		// It follows the person to the web.
		await delay(1500);
		const web = await WebTab.open(context);
		try {
			await waitUntil(
				async () => (await web.computed(SIDEBAR, "background-color")) === BLUE,
				"the style on the web",
				30_000,
			);
			if (process.env.E2E_SHOTS)
				await web.screenshot(`${process.env.E2E_SHOTS}/a-04-web.png`);
			expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
		} finally {
			await web.close();
		}

		// Safe mode turns it off in one step, and back on.
		await openModsSettings(app);
		await clickInMods(app, "safe-mode");
		await waitUntil(
			async () =>
				BUILT_IN.test((await computed(app, SIDEBAR, "background-color")) ?? ""),
			"safe mode to take the style away",
		);
		await shot(app, "a-05-safe-mode");
		await clickInMods(app, "safe-mode");
		await waitUntil(
			async () => (await computed(app, SIDEBAR, "background-color")) === BLUE,
			"the style back after safe mode",
		);

		// Undo removes it.
		await clickInMods(app, "undo");
		await waitUntil(
			async () =>
				BUILT_IN.test((await computed(app, SIDEBAR, "background-color")) ?? ""),
			"undo to remove the style",
		);
		await closeSettings(app);
		await shot(app, "a-06-undone");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
