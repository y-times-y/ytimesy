import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	askCustomize,
	clickInMods,
	closeSettings,
	openModsSettings,
	shot,
	useKeyModelHere,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const PLUGIN = {
	"test-runner/mod.json": JSON.stringify({
		id: "test-runner",
		name: "Test runner",
		version: "1.0.0",
		api: 1,
		kind: "plugin",
		node: "plugin.js",
		description: "Runs the tests.",
	}),
	"test-runner/plugin.js": `exports.activate = (ytimesy) => {
	ytimesy.tools.register({
		name: "run_tests",
		description: "Runs the project's tests",
		inputSchema: { type: "object", properties: {} },
		run: (_input, context) => "3 passed, 1 failed: login.test.ts (in " + require("node:path").basename(context.cwd || "") + ", pid " + process.pid + ")",
	});
	ytimesy.tools.register({
		name: "crash",
		description: "Stops this plugin's process",
		inputSchema: { type: "object", properties: {} },
		run: () => { setTimeout(() => process.exit(7)); return new Promise(() => {}); },
	});
};`,
};
const RUN = "plugin_test_runner_run_tests";
const CRASH = "plugin_test_runner_crash";

const pluginState = (app: Desktop) =>
	app.c.eval<string | null>(
		`window.ytimesyDesktop.mods.read().then(s => (s.plugins || []).find(p => p.folder === 'test-runner')?.state ?? null)`,
	);

/** The model calls one tool when the message holds `ask`, then answers with what it got. */
function callsTool(app: Desktop, ask: string, name: string) {
	app.model.script = (request) => {
		if (!request.lastUser.includes(ask)) return undefined;
		return request.toolsSince === 0
			? { tool: { name, input: {} } }
			: { text: `Result: ${request.lastToolResult.slice(0, 160)}` };
	};
}

test("a full-access plugin the agent wrote is blocked until allowed, then its tool works in a chat, and a crash in it leaves the app fine", () =>
	journey(
		context,
		"mods-plugins",
		async (app) => {
			const problems = await watchProblems(app);
			// The person asks Customize for a tool; the agent writes a plugin.
			const ask = "Add a tool that runs the tests";
			const files = Object.entries(PLUGIN);
			app.model.script = (request) => {
				if (!request.lastUser.includes(ask)) return undefined;
				const next = files[request.toolsSince];
				return next
					? {
							tool: {
								name: "write",
								input: { path: next[0], content: next[1] },
							},
						}
					: { text: "Done: a test runner plugin. Allow it in Settings, Mods." };
			};
			await useKeyModelHere(app);
			await openModsSettings(app);
			await askCustomize(app, ask);
			await waitUntil(
				async () => (await pluginState(app)) === "blocked",
				"the plugin, blocked",
				60_000,
			);

			// Blocked: a chat is not offered its tool.
			const chat = await app.startChatInAddedFolder("What tools do you have?");
			await app.waitForReply(chat.chatId, "What tools do you have?");
			const before = app.model.requestsFor("What tools do you have?");
			expect(before.length).toBeGreaterThan(0);
			expect(before.flatMap((request) => request.tools)).not.toContain(RUN);

			// The person allows plugins, then this one, after the prompt that names full access.
			await openModsSettings(app);
			await clickInMods(app, "allow-plugins");
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.querySelector('[data-plugin="test-runner"] button')?.disabled`,
						false,
					),
				"the plugin's Allow button",
			);
			await app.c.eval(
				`[...document.querySelectorAll('[data-plugin="test-runner"] button')].find(b => b.textContent === 'Allow').click()`,
				false,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-plugin-trust="test-runner"]'))`,
						false,
					),
				"the full-access prompt",
			);
			const prompt = await app.c.eval<string>(
				`document.querySelector('[data-plugin-trust="test-runner"]').innerText`,
				false,
			);
			expect(prompt).toMatch(/files/);
			expect(prompt).toMatch(/network/);
			expect(prompt).toMatch(/accounts/);
			await shot(app, "c-01-trust-prompt");
			await app.c.eval(
				`[...document.querySelectorAll('[data-plugin-trust="test-runner"] button')].find(b => b.textContent === 'Allow full access').click()`,
				false,
			);
			await waitUntil(
				async () => (await pluginState(app)) === "running",
				"the plugin to run",
				30_000,
			);
			await shot(app, "c-02-running");
			await closeSettings(app);

			// Its tool works in a chat: run in the plugin's own process, in the chat's folder.
			const asked = "Run the tests please";
			callsTool(app, asked, RUN);
			await app.openThread(chat.chatId);
			await app.send(asked);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes('Result: 3 passed, 1 failed: login.test.ts')`,
						false,
					),
				"the plugin tool's answer in the chat",
				60_000,
			);
			const used = app.model
				.requestsFor(asked)
				.find((request) => request.sawToolResult);
			expect(used?.lastToolResult).toMatch(
				/^3 passed, 1 failed: login.test.ts \(in shop-app[\w-]*, pid \d+\)$/,
			);
			expect(used?.tools).toContain(RUN);
			await shot(app, "c-03-tool-in-chat");

			// A crash in the plugin: the call fails with a short reason, the app keeps working.
			const crash = "Crash the plugin";
			callsTool(app, crash, CRASH);
			await app.send(crash);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes('Result: ') && document.body.innerText.includes('The plugin stopped')`,
						false,
					),
				"the failed call's answer",
				60_000,
			);
			await waitUntil(
				async () => (await pluginState(app)) === "failed",
				"the plugin marked stopped",
			);
			app.model.script = undefined;
			await app.send("Still with me?");
			await app.waitForReply(chat.chatId, "Still with me?");
			await openModsSettings(app);
			await delay(500);
			await shot(app, "c-04-after-crash");

			// Safe mode turns plugins off too.
			await clickInMods(app, "safe-mode");
			await waitUntil(
				async () => (await pluginState(app)) === "off",
				"safe mode to stop the plugin",
			);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));
