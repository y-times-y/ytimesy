import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { shot, waitUntil, watchProblems } from "../mods";

const context = inject("e2e");

const ASK = "Check the readme";
/** One mod with a background, a see-through theme, a panel tab and an icon button. */
const SKY = {
	"mod.json": JSON.stringify({
		id: "night-sky",
		name: "Night sky",
		version: "1.0.0",
		api: 1,
		description: "A sky behind the app that brightens while the agent works.",
		capabilities: ["chat.read", "storage", "composer.insert"],
		main: "main.js",
		events: ["turn.started", "turn.finished"],
		slots: [
			{ type: "background", id: "sky", title: "Sky", entry: "sky.html" },
			{ type: "theme", id: "glass", title: "Glass", entry: "glass.css" },
			{ type: "panel.tab", id: "calls", title: "Calls", entry: "calls.html" },
			{ type: "composer.action", id: "go", title: "Launch", icon: "rocket" },
		],
	}),
	// The background counts the turn events it hears (pages hear them now, not only main).
	"sky.html": `<canvas id="c"></canvas><script>
let started = 0, finished = 0;
const save = () => ytimesy.storage.set("sky", started + "/" + finished).catch(() => {});
ytimesy.on("turn.started", () => { started++; save(); });
ytimesy.on("turn.finished", () => { finished++; save(); });
</script>`,
	"glass.css": `:root { --app-accent: rgb(255, 0, 170); --app-glow: rgb(1, 2, 3); }
:root[data-mod-background] body { background: transparent; }`,
	// The panel reports the theme it was sent and the tool calls chat.read lists.
	"calls.html": `<p id="out"></p><script>
ytimesy.on("theme", () => {
	const css = getComputedStyle(document.documentElement);
	ytimesy.storage.set("theme", css.getPropertyValue("--app-accent").trim() + "|" + css.getPropertyValue("--app-glow").trim()).catch(() => {});
});
ytimesy.on("turn.finished", async () => {
	const chat = await ytimesy.chat.read();
	ytimesy.storage.set("tools", chat.tools.map((t) => t.name + ":" + (t.target || "")).join(",")).catch(() => {});
});
</script>`,
	"main.js": `ytimesy.on("action", () => ytimesy.composer.insert("Liftoff").catch(() => {}));`,
};

const stored = (
	app: { c: { eval<T>(js: string, b: boolean): Promise<T> } },
	key: string,
) =>
	app.c.eval<string>(
		`JSON.parse(localStorage.getItem("ytimesy.mod-storage.night-sky") || "{}")[${JSON.stringify(key)}] || ""`,
		false,
	);

test("a background mod draws behind the app and is never in the way; its pages hear turns and follow the theme; the page marks a running turn; buttons show their icon; chat.read lists tool calls", () =>
	journey(
		context,
		"mods-backgrounds",
		async (app) => {
			const problems = await watchProblems(app);
			app.model.script = (request) =>
				request.lastUser.includes(ASK)
					? request.toolsSince === 0
						? {
								tool: { name: "bash", input: { command: "cat README.md" } },
								// Long enough to see the turn running.
								delayMs: 3000,
							}
						: { text: "The readme has one heading." }
					: undefined;
			const chat = await app.startChatInAddedFolder("Say hello");
			await app.waitForState(chat.chatId, "idle", 60_000);
			// The page has shown the first turn end (a message sent before that joins it).
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.documentElement.dataset.agentTurn === undefined && document.querySelector('.session-send')?.getAttribute('aria-label') !== 'Stop'`,
						false,
					),
				"the first turn to end on the page",
			);

			await app.c.eval(
				`window.ytimesyDesktop.mods.add("night-sky", ${JSON.stringify(SKY)})`,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('.mod-background iframe[data-mod-loaded=true]'))`,
						false,
					),
				"the background to load",
			);
			const layer = await app.c.eval<{
				position: string;
				zIndex: string;
				pointer: string;
				inert: boolean;
				hidden: string | null;
				marked: string | undefined;
				hit: string;
			}>(
				`(() => {
					const layer = document.querySelector('.mod-background');
					const css = getComputedStyle(layer);
					const hit = document.elementFromPoint(innerWidth / 2, innerHeight / 2);
					return {
						position: css.position,
						zIndex: css.zIndex,
						pointer: getComputedStyle(layer.querySelector('iframe')).pointerEvents,
						inert: layer.inert,
						hidden: layer.getAttribute('aria-hidden'),
						marked: document.documentElement.dataset.modBackground,
						hit: hit ? hit.tagName : '',
					};
				})()`,
				false,
			);
			expect(layer).toMatchObject({
				position: "fixed",
				zIndex: "-1",
				pointer: "none",
				inert: true,
				hidden: "true",
				marked: "night-sky:sky",
			});
			// The middle of the window is the app, not the background's frame.
			expect(layer.hit).not.toBe("IFRAME");

			// The button draws the icon the manifest named.
			expect(
				await app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mod-slot="night-sky:go"] svg.lucide-rocket'))`,
					false,
				),
			).toBe(true);

			// Theme tokens, the built-in ones and a style's own, reach a mod's page.
			await app.c.eval(
				`document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true' && document.querySelector('.workspace-inspector-toggle')?.click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-mod-tab="night-sky:calls"] button'))`,
						false,
					),
				"the mod's tab",
			);
			await app.c.eval(
				`document.querySelector('[data-mod-tab="night-sky:calls"] button').click()`,
				false,
			);
			await waitUntil(
				async () =>
					(await stored(app, "theme")) === "rgba(255, 0, 170, 1)|rgb(1, 2, 3)",
				"the theme in the mod's frame",
			).catch(async (error) => {
				throw new Error(
					`${error.message}: got "${await stored(app, "theme")}"`,
				);
			});

			// A running turn marks the page; the background and the panel hear the turn.
			await app.send(ASK);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.documentElement.dataset.agentTurn === 'running'`,
						false,
					),
				"the running mark",
			);
			await shot(app, "bg-01-running");
			await app.waitForState(chat.chatId, "idle", 60_000);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.documentElement.dataset.agentTurn === undefined`,
						false,
					),
				"the mark to go when the turn ends",
			);
			await waitUntil(
				async () => (await stored(app, "sky")) === "1/1",
				"the background to hear the turn",
			).catch(async (error) => {
				throw new Error(`${error.message}: got "${await stored(app, "sky")}"`);
			});
			await waitUntil(
				async () => (await stored(app, "tools")).includes("bash:cat README.md"),
				"chat.read to list the tool call",
			);
			await delay(300);
			await shot(app, "bg-02-after");

			// Safe mode is still one step: the background goes with everything else.
			await app.c.eval("window.ytimesyDesktop.mods.setSafeMode(true)");
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.querySelector('.mod-background') && document.documentElement.dataset.modBackground === undefined`,
						false,
					),
				"safe mode to take the background away",
			);
			await app.c.eval("window.ytimesyDesktop.mods.setSafeMode(false)");

			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
