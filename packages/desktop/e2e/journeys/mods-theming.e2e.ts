import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	clickInMods,
	closeSettings,
	computed,
	openModsSettings,
	shot,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

/** Calm light's canvas, as the page resolves it. */
const CANVAS = "rgb(247, 245, 240)";
const LIGHT = `document.documentElement.getAttribute("data-app-scheme") === "light"`;

/** A mod page that keeps what its frame sees of the theme in its storage, where the journey reads it. */
const PROBE = {
	"mod.json": JSON.stringify({
		id: "theme-probe",
		name: "Theme probe",
		version: "1.0.0",
		api: 2,
		capabilities: ["storage"],
		slots: [
			{
				type: "sidebar.section",
				id: "probe",
				title: "Probe",
				entry: "probe.html",
			},
		],
	}),
	"probe.html": `<p id="seen" style="margin:0;color:var(--app-text-muted)">Theme</p>
<script>
const keep = () => {
	const style = getComputedStyle(document.documentElement);
	const seen = { bg: style.getPropertyValue("--app-bg").trim(), muted: style.getPropertyValue("--app-text-muted").trim(), scheme: document.documentElement.style.colorScheme || style.colorScheme };
	ytimesy.storage.set("seen", JSON.stringify(seen)).catch(() => {});
};
keep();
setInterval(keep, 300);
</script>`,
};

/** A theme whose secondary text is too faint to read: the contrast check warns. */
const FAINT = {
	"mod.json": JSON.stringify({
		id: "faint-text",
		name: "Faint text",
		version: "1.0.0",
		api: 2,
		slots: [
			{ type: "theme", id: "theme", title: "Faint text", entry: "theme.css" },
		],
	}),
	"theme.css": ":root { --app-text-muted: #d9d6cf; }\n",
};

const seen = (app: Desktop) =>
	app.c.eval<{ bg: string; muted: string; scheme: string } | null>(
		`JSON.parse(JSON.parse(localStorage.getItem("ytimesy.mod-storage.theme-probe") || "{}").seen || "null")`,
		false,
	);

const lightPage = (app: Desktop) => app.c.eval<boolean>(LIGHT, false);

/** A colour property as plain rgb(), however the browser keeps it (color-mix() stays oklab). */
const RESOLVE = `((value) => { const c = document.createElement("canvas"); c.width = c.height = 1; const x = c.getContext("2d"); x.fillStyle = value; x.fillRect(0, 0, 1, 1); const [r, g, b] = x.getImageData(0, 0, 1, 1).data; return "rgb(" + r + ", " + g + ", " + b + ")"; })`;
const color = (app: Desktop, selector: string, property: string) =>
	app.c.eval<string | null>(
		`(() => { const e = document.querySelector(${JSON.stringify(selector)}); return e ? ${RESOLVE}(getComputedStyle(e).getPropertyValue(${JSON.stringify(property)})) : null; })()`,
		false,
	);

test("a light theme: the whole app turns light from two colours, mod pages follow it, a faint theme gets a contrast warning, the web matches, safe mode takes it away, and nothing goes wrong", () =>
	journey(context, "mods-theming", async (app) => {
		const problems = await watchProblems(app);
		// Customization ships behind the server's flag; until the stack turns it on there is nothing to see.
		if (
			(await app.c.eval<string | undefined>(
				"document.documentElement.dataset.customization",
				false,
			)) !== "on"
		) {
			console.warn(
				"[mods-theming] customization is off in this stack: skipped",
			);
			return;
		}
		const builtIn = await color(app, "html", "background-color");
		await shot(app, "theme-01-before");

		// A mod page to see what frames get.
		await app.c.eval(
			`window.ytimesyDesktop.mods.add("theme-probe", ${JSON.stringify(PROBE)})`,
		);
		await waitUntil(
			async () =>
				/^rgba\(\d+, \d+, \d+, 1\)$/.test((await seen(app))?.bg ?? ""),
			"the probe with the page's built-in look",
		).catch(async (error) => {
			const state = await app.c.eval<string>(
				`JSON.stringify({ seen: localStorage.getItem("ytimesy.mod-storage.theme-probe"), frames: [...document.querySelectorAll("iframe[data-mod-frame]")].map(f => [f.dataset.modSlot, f.dataset.modLoaded, (f.getAttribute("srcdoc") || "").match(/ytimesy-theme[^<]*/)?.[0]]) })`,
				false,
			);
			const mods = await app.c.eval<string>(
				"window.ytimesyDesktop.mods.read().then(s => JSON.stringify({ mods: (s.mods || []).map(m => m.folder), off: s.off, safe: s.safeMode }))",
			);
			throw new Error(`${error.message}: ${state} ${mods}`);
		});

		// The person adds Calm light from the examples.
		await openModsSettings(app);
		await app.c.eval(
			`[...document.querySelectorAll('[data-mods-example="calm-light"] button')].find(b => b.textContent.trim() === 'Add').click()`,
			false,
		);
		await waitUntil(() => lightPage(app), "the light look", 30_000);
		await waitUntil(
			async () => (await color(app, "html", "background-color")) === CANVAS,
			"the page in the theme's canvas",
		).catch(async (error) => {
			await shot(app, "theme-debug-canvas");
			const state = await app.c.eval<string>(
				`(() => { const s = getComputedStyle(document.documentElement); return JSON.stringify({ bg: s.backgroundColor, canvas: s.getPropertyValue("--app-canvas"), derived: s.getPropertyValue("--app-derived-bg"), appBg: s.getPropertyValue("--app-bg"), sheets: document.adoptedStyleSheets.map(x => x.cssRules.length), attrs: [...document.documentElement.attributes].map(a => a.name + "=" + a.value) }); })()`,
				false,
			);
			throw new Error(`${error.message}: ${state}`);
		});
		// Every region is light, from two colours: no rule of the theme targets them.
		for (const region of ['[data-slot="sidebar"]', '[data-slot="settings"]']) {
			const shown = (await color(app, region, "background-color")) ?? "";
			const [r = 0, g = 0, b = 0] = (shown.match(/\d+/g) ?? []).map(Number);
			expect(r + g + b, `${region} ${shown}`).toBeGreaterThan(600);
		}
		// The contrast check: Calm light meets AA.
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`document.querySelector('[data-mods=contrast]')?.textContent.includes('Meets AA') ?? false`,
					false,
				),
			"the contrast check",
		);
		expect(
			await app.c.eval<number>(
				`document.querySelectorAll('[data-mods=contrast] [data-contrast=low]').length`,
				false,
			),
		).toBe(0);
		await shot(app, "theme-02-settings-light");

		// Mod pages follow the theme, live.
		await waitUntil(async () => {
			const frame = await seen(app);
			return frame?.scheme === "light" && frame.bg === "rgba(247, 245, 240, 1)";
		}, "the probe in the light theme");
		await closeSettings(app);
		await delay(500);
		await shot(app, "theme-03-app-light");

		// Code colours come from the theme.
		expect(
			(
				await app.c.eval<string>(
					`getComputedStyle(document.documentElement).getPropertyValue('--app-code-keyword').trim()`,
					false,
				)
			).toLowerCase(),
		).toBe("#a3374a");

		// A theme with faint secondary text: the check warns, and the probe gets the new colour.
		await app.c.eval(
			`window.ytimesyDesktop.mods.add("faint-text", ${JSON.stringify(FAINT)})`,
		);
		await openModsSettings(app);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mods=contrast] [data-contrast-pair=muted][data-contrast=low]'))`,
					false,
				),
			"the contrast warning",
		);
		await waitUntil(
			async () => (await seen(app))?.muted === "rgba(217, 214, 207, 1)",
			"the probe with the faint colour",
		);
		await shot(app, "theme-04-contrast-warning");
		await app.c.eval(`window.ytimesyDesktop.mods.remove("faint-text")`);

		// It follows the person to the web.
		await delay(1500);
		const web = await WebTab.open(context);
		try {
			await web.page.waitForFunction(LIGHT, undefined, { timeout: 30_000 });
			await web.page.waitForFunction(
				`${RESOLVE}(getComputedStyle(document.documentElement).backgroundColor) === ${JSON.stringify(CANVAS)}`,
				undefined,
				{ timeout: 30_000 },
			);
			if (process.env.E2E_SHOTS)
				await web.screenshot(`${process.env.E2E_SHOTS}/theme-05-web.png`);
			expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
		} finally {
			await web.close();
		}

		// Safe mode takes the theme away in one step, and back.
		await openModsSettings(app);
		await clickInMods(app, "safe-mode");
		await waitUntil(
			async () =>
				!(await lightPage(app)) &&
				(await color(app, "html", "background-color")) === builtIn,
			"safe mode to take the light look away",
		);
		expect(
			await app.c.eval<boolean>(
				`Boolean(document.querySelector('[data-mods=contrast]'))`,
				false,
			),
		).toBe(false);
		await shot(app, "theme-06-safe-mode");
		await clickInMods(app, "safe-mode");
		await waitUntil(() => lightPage(app), "the light look back");

		// Removing the theme gives the built-in look back; the probe follows.
		await app.c.eval(`window.ytimesyDesktop.mods.remove("calm-light")`);
		await waitUntil(
			async () =>
				!(await lightPage(app)) &&
				(await color(app, "html", "background-color")) === builtIn,
			"the built-in look back",
		);
		await waitUntil(
			async () => (await seen(app))?.scheme === "dark",
			"the probe back in the built-in look",
		);
		await app.c.eval(`window.ytimesyDesktop.mods.remove("theme-probe")`);
		await closeSettings(app);
		await shot(app, "theme-07-built-in");

		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
