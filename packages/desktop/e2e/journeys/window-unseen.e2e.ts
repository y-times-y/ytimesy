import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	SHADER_EXAMPLE_FILES,
	SHADER_EXAMPLE_ID,
} from "../../../../src/domain/mod-shader-example";
import { journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// A hidden or minimized window kept drawing 120 times a second, since
// its page cannot tell (background throttling is off so chats go on). The app
// says so now. The journeys' windows are never on screen, so the system's own
// event is raised on the real window from the app's main process.

/** Runs in the app's main process: raises the window event named in a file, once. */
const EVENTS_CODE = (file: string) => `
if (process.type === "browser") {
	const fs = require("node:fs");
	let done = "";
	setInterval(() => {
		try {
			const [id, name] = fs.readFileSync(${JSON.stringify(file)}, "utf8").split(" ");
			if (id === done) return;
			done = id;
			for (const w of require("electron").BrowserWindow.getAllWindows()) w.emit(name);
		} catch {}
	}, 50);
}`;

test("@mac a window nobody can see draws nothing, and its chat goes on", async () => {
	let file = "";
	await journey(
		context,
		"window-unseen",
		async (app) => {
			let turn = 0;
			const raise = (name: "hide" | "show") =>
				writeFileSync(file, `${++turn} ${name}`);
			const marked = () =>
				app.c.eval<boolean>(
					"document.documentElement.dataset.windowSeen === 'no'",
					false,
				);
			/** Endless animations that move by themselves or by the app's clock, over 300 ms. */
			const moving = () =>
				app.c.eval<number>(
					`(async () => {
						const loops = document.getAnimations().filter((a) => a.effect?.getComputedTiming().iterations === Infinity);
						const at = loops.map((a) => a.currentTime);
						await new Promise((done) => setTimeout(done, 300));
						return loops.filter((a, i) => a.playState !== "idle" && a.currentTime !== at[i]).length;
					})()`,
					true,
				);
			await app.addProjectFromFolder();
			await app.c.eval(
				`window.ytimesyDesktop.mods.add(${JSON.stringify(SHADER_EXAMPLE_ID)}, ${JSON.stringify(SHADER_EXAMPLE_FILES)})`,
				true,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						"Boolean(document.querySelector('.mod-background iframe[data-mod-loaded=true]'))",
						false,
					),
				"the scene",
			);
			const release = app.model.hold("Work for a while");
			const chat = await app.startChat("Work for a while");
			await waitUntil(async () => (await moving()) > 0, "the working signs");

			raise("hide");
			await waitUntil(marked, "the page to hear it is unseen");
			expect(await moving()).toBe(0);

			// The chat's reply and its notice arrive while nobody looks.
			await app.c.eval(
				`(() => { window.notices = []; document.hasFocus = () => false; window.Notification = class { static permission = "granted"; constructor(title, options) { window.notices.push({ title, body: options?.body, tag: options?.tag, at: Date.now() }); } close() {} }; })()`,
				false,
			);
			// None at all and one too many are different bugs: the failure says which, and when.
			const notices = () =>
				app.c.eval<{ title: string; body?: string }[]>("window.notices", false);
			await delay(20_000);
			expect(await notices(), "notices while the chat still works").toEqual([]);
			release();
			await app.waitForReply(chat.chatId, "Work for a while", 30_000);
			await waitUntil(
				async () => (await notices()).length > 0,
				"the notice of the finished turn",
			);
			const shown = await notices();
			expect(shown, `the notices: ${JSON.stringify(shown)}`).toHaveLength(1);
			expect(shown[0]).toMatchObject({
				title: "Work for a while",
				body: "Finished",
			});
			expect(await marked()).toBe(true);

			// A page that loads while unseen is told too.
			await app.reload();
			await waitUntil(marked, "the new page to hear it is unseen");

			raise("show");
			await waitUntil(async () => !(await marked()), "the window to be back");
			const again = app.model.hold("And once more");
			const next = await app.startChat("And once more");
			await waitUntil(async () => (await moving()) > 0, "the signs to move");
			again();
			await app.waitForState(next.chatId, "idle", 30_000);
		},
		{
			repos: ["build-app"],
			env: (dir) => {
				file = join(dir, "window-event");
				const code = join(dir, "window-events.cjs");
				writeFileSync(code, EVENTS_CODE(file));
				return { NODE_OPTIONS: `--require=${JSON.stringify(code)}` };
			},
		},
	);
});
