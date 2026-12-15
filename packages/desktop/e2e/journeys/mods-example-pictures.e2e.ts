import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inject, test } from "vitest";
import { EXAMPLE_MODS } from "../../../../src/features/mods/examples";
import { type Desktop, journey } from "../harness";
import { waitUntil } from "../mods";

/**
 * Settings, Mods' example pictures (public/mods/examples/<id>-before.png and
 * -after.png): the real app with synthetic data, before and after each
 * example is added, cropped to the part it changes. Run on demand:
 *   E2E_EXAMPLE_PICTURES=<folder> pnpm e2e:desktop mods-example-pictures
 * then copy the folder's pictures into public/mods/examples.
 */
const context = inject("e2e");
const OUT = process.env.E2E_EXAMPLE_PICTURES ?? "";

const REGION: Record<string, string> = {
	"pr-checklist": "#workspace-inspector",
	"token-usage": "#workspace-inspector",
	"turn-cost": '[data-slot="composer"]',
	"summarize-chat": '[data-slot="message"][data-role="assistant"]',
	standup: '[data-slot="composer"]',
	"compact-sidebar": '[data-slot="sidebar"]',
	"ask-for-tests": '[data-slot="composer"]',
	"github-status": '[data-slot="sidebar"]',
	"calm-light": "body",
};

async function picture(app: Desktop, selector: string, file: string) {
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`Boolean(document.querySelector(${JSON.stringify(selector)})?.getBoundingClientRect().width)`,
				false,
			),
		`${selector} on screen`,
		15_000,
	);
	const box = await app.c.eval<{
		x: number;
		y: number;
		width: number;
		height: number;
	}>(
		`(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: r.x, y: r.y, width: r.width, height: Math.min(r.height, 640) }; })()`,
		false,
	);
	const { data } = await app.c.send<{ data: string }>(
		"Page.captureScreenshot",
		{
			format: "png",
			clip: { ...box, scale: 1 },
		},
	);
	writeFileSync(file, Buffer.from(data, "base64"));
	// sips is macOS only; elsewhere the picture keeps its full size.
	if (process.platform === "darwin")
		execFileSync("sips", ["--resampleWidth", "480", file], { stdio: "ignore" });
}

/** The right panel open, for the examples that add a tab there. */
async function openPanel(app: Desktop) {
	await app.c.eval(
		`document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true' && document.querySelector('.workspace-inspector-toggle')?.click()`,
		false,
	);
	await delay(600);
}

/** What makes each example show: its tab open, a turn finished, a command run. */
async function show(app: Desktop, id: string) {
	const tab = {
		"pr-checklist": "pr-checklist:list",
		"token-usage": "token-usage:usage",
	}[id];
	if (tab) {
		await openPanel(app);
		await app.c.eval(
			`document.querySelector('[data-mod-tab="${tab}"] button')?.click()`,
			false,
		);
	}
	if (id === "standup") {
		await app.c.eval(`document.querySelector('textarea').focus()`, false);
		await app.c.send("Input.insertText", { text: "/standup" });
		await delay(300);
		await app.c.send("Input.dispatchKeyEvent", {
			type: "rawKeyDown",
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
		await app.c.send("Input.dispatchKeyEvent", {
			type: "keyUp",
			key: "Enter",
			code: "Enter",
			windowsVirtualKeyCode: 13,
		});
	}
	if (id === "turn-cost") {
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('iframe[data-mod-frame="turn-cost"][data-mod-loaded=true]'))`,
					false,
				),
			"the cost mod to load",
		);
		await app.send("How big is the bundle?");
		await app.waitForReply(
			(await app.path()).split("/thread/")[1] ?? "",
			"How big is the bundle?",
		);
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mod-slot="turn-cost:cost"]'))`,
					false,
				),
			"the cost status",
		);
	}
	if (id === "summarize-chat") {
		const at = await app.c.eval<{ x: number; y: number }>(
			`(() => { const r = document.querySelector('[data-slot="message"][data-role="assistant"]').getBoundingClientRect(); return { x: r.x + 40, y: r.y + r.height / 2 }; })()`,
			false,
		);
		await app.c.send("Input.dispatchMouseEvent", {
			type: "mouseMoved",
			x: at.x,
			y: at.y,
		});
	}
	if (id === "github-status") {
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mod-question=host]'))`,
					false,
				),
			"the one-time question",
		);
		await app.c.eval(
			`[...document.querySelectorAll('[data-mod-question=host] button')].find(b => b.textContent === 'Allow')?.click()`,
			false,
		);
		await delay(4000);
	}
	await delay(2000);
}

test.skipIf(!OUT)(
	"pictures of each example mod, before and after",
	() =>
		journey(
			context,
			"mods-example-pictures",
			async (app) => {
				mkdirSync(OUT, { recursive: true });
				const chat = await app.startChatInAddedFolder(
					"Add a login form to the settings page",
				);
				await app.waitForReply(
					chat.chatId,
					"Add a login form to the settings page",
				);
				for (const example of EXAMPLE_MODS) {
					const region = REGION[example.id] ?? "body";
					if (region === "#workspace-inspector") await openPanel(app);
					await picture(app, region, join(OUT, `${example.id}-before.png`));
					await app.c.eval(
						`window.ytimesyDesktop.mods.add(${JSON.stringify(example.id)}, ${JSON.stringify(example.files)})`,
					);
					await waitUntil(
						() =>
							app.c.eval<boolean>(
								`window.ytimesyDesktop.mods.read().then(s => s.mods.some(m => m.folder === ${JSON.stringify(example.id)}))`,
							),
						`${example.id} added`,
					);
					await delay(1000);
					await show(app, example.id);
					await picture(app, region, join(OUT, `${example.id}-after.png`));
					await app.c.eval(
						`window.ytimesyDesktop.mods.remove(${JSON.stringify(example.id)})`,
					);
					await delay(800);
				}
			},
			{ repos: ["shop-app"] },
		),
	// Eight examples, each added, shown, pictured and removed.
	600_000,
);
