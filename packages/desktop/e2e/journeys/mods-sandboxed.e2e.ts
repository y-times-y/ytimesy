import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import {
	askCustomize,
	clickInMods,
	closeSettings,
	modLoaded,
	openModsSettings,
	shot,
	toastsSoFar,
	useKeyModelHere,
	WebTab,
	waitUntil,
	watchProblems,
} from "../mods";

const context = inject("e2e");

const CHECKLIST_TAB = "pr-checklist:list";
const CHECKLIST_MANIFEST = JSON.stringify(
	{
		id: "pr-checklist",
		name: "PR checklist",
		version: "1.0.0",
		api: 1,
		description: "Checks before a pull request.",
		capabilities: ["storage"],
		slots: [
			{
				type: "panel.tab",
				id: "list",
				title: "Checklist",
				entry: "panel.html",
			},
		],
	},
	null,
	2,
);
const CHECKLIST_PAGE = `<ul><li><label><input type="checkbox"> Tests pass</label></li></ul>
<script>ytimesy.storage.get("done").then(() => {});</script>`;

/**
 * The scripted agent writes these files in order, one tool call each, looks at
 * the result (the app does not let a turn that changed something finish
 * without), and says it is done. When the app then sends a notice of its own
 * (a critique of a big change such as a new mod, a refused finish), a user
 * text that does not carry the request, it looks once more and says it again.
 */
function agentWrites(
	app: Desktop,
	ask: string,
	files: [string, string][],
	done: string,
) {
	const look = { tool: { name: "look", input: { screens: ["chat"] } } };
	app.model.script = (request) => {
		if (!request.tools.includes("look")) return undefined;
		if (request.lastUser.includes(ask)) {
			const next = files[request.toolsSince];
			if (next)
				return {
					tool: { name: "write", input: { path: next[0], content: next[1] } },
				};
			return request.toolsSince > files.length ? { text: done } : look;
		}
		if (!request.allUserText.includes(ask)) return undefined;
		return request.toolsSince > 0 ? { text: done } : look;
	};
}

async function customize(app: Desktop, ask: string, done: string) {
	await openModsSettings(app);
	await askCustomize(app, ask);
	await waitUntil(
		() =>
			app.c.eval<boolean>(
				`document.body.innerText.includes(${JSON.stringify(done)})`,
				false,
			),
		"the agent's answer",
		60_000,
	);
	// The turn's version is saved when the turn ends, and a turn that changed
	// something ends after the app's own look and critique rounds, which take
	// longer than the first answer on a slow machine: wait for the chat to be idle.
	const chatId = (await app.path()).split("/thread/")[1] ?? "";
	const answered = Date.now();
	await app.waitForState(chatId, "idle", 150_000);
	console.error(
		`[e2e] the turn ended ${((Date.now() - answered) / 1000).toFixed(1)} s after its answer`,
	);
}

const modTab = (app: Desktop, key: string) =>
	app.c.eval<boolean>(
		`Boolean(document.querySelector('[data-mod-tab=${JSON.stringify(key)}]'))`,
		false,
	);

async function openModTab(app: Desktop, key: string) {
	await app.c.eval(
		`(() => { const b = document.querySelector('[data-mod-tab=${JSON.stringify(key)}] button'); if (document.querySelector('#workspace-inspector')?.getAttribute('aria-hidden') === 'true') document.querySelector('.workspace-inspector-toggle')?.click(); b?.click(); })()`,
		false,
	);
	await waitUntil(
		() => modLoaded(app, key),
		`the mod tab ${key} to load`,
		20_000,
	);
}

test("a person asks Customize for a mod: the agent writes it, its tab shows live, it follows them to the web, and undo removes it", () =>
	journey(context, "mods-customize", async (app) => {
		const problems = await watchProblems(app);
		const ask = "Add a PR checklist tab to the right panel";
		const done = "Done: the checklist tab is in the right panel.";
		agentWrites(
			app,
			ask,
			[
				["pr-checklist/mod.json", CHECKLIST_MANIFEST],
				["pr-checklist/panel.html", CHECKLIST_PAGE],
			],
			done,
		);
		await useKeyModelHere(app);
		expect(await modTab(app, CHECKLIST_TAB)).toBe(false);
		await customize(app, ask, done);
		await waitUntil(
			() => modTab(app, CHECKLIST_TAB),
			"the mod's tab, live",
			20_000,
		);
		await openModTab(app, CHECKLIST_TAB);
		await shot(app, "b-01-mod-live");

		// One version for the turn, then it follows the person to the web.
		await waitUntil(
			async () =>
				(
					await app.c.eval<{ label: string }[]>(
						"window.ytimesyDesktop.mods.history()",
					)
				).some((entry) => entry.label === `After: ${ask}`),
			"the turn's version",
		);
		await delay(1500);
		const web = await WebTab.open(context);
		try {
			await web.page.waitForSelector(`[data-mod-tab="${CHECKLIST_TAB}"]`, {
				timeout: 30_000,
			});
			await web.page.click(".workspace-inspector-toggle");
			await web.page.click(`[data-mod-tab="${CHECKLIST_TAB}"] button`);
			await web.page.waitForSelector(
				`iframe[data-mod-slot="${CHECKLIST_TAB}"][data-mod-loaded="true"]`,
				{
					timeout: 20_000,
				},
			);
			if (process.env.E2E_SHOTS)
				await web.screenshot(`${process.env.E2E_SHOTS}/b-02-mod-on-web.png`);
			expect(await web.problems()).toEqual({ toasts: [], pageErrors: [] });
		} finally {
			await web.close();
		}

		// Undo removes it.
		await openModsSettings(app);
		await clickInMods(app, "undo");
		await waitUntil(
			async () => !(await modTab(app, CHECKLIST_TAB)),
			"undo to remove the tab",
		);
		await closeSettings(app);
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));

test("a change that crashes the mod goes back to its last working version by itself, and the app keeps working", () =>
	journey(
		context,
		"mods-crash-revert",
		async (app) => {
			const problems = await watchProblems(app);
			// The checklist from the examples, working.
			await openModsSettings(app);
			await app.c.eval(
				`document.querySelector('[data-mods-example="pr-checklist"] button').click()`,
				false,
			);
			await waitUntil(
				() => modTab(app, "pr-checklist:list"),
				"the example's tab",
			);
			await closeSettings(app);
			await openModTab(app, "pr-checklist:list");

			const ask = "Make the checklist fancier";
			const done = "Done: the checklist is fancier.";
			agentWrites(
				app,
				ask,
				[
					[
						"pr-checklist/panel.html",
						`<script>throw new Error("broken on purpose")</script>`,
					],
				],
				done,
			);
			await useKeyModelHere(app);
			await customize(app, ask, done);
			await waitUntil(
				async () =>
					(await toastsSoFar(app)).some((text) =>
						text.includes("PR checklist went back to its last working version"),
					),
				"the calm notice that it went back",
				30_000,
			);
			const page = await app.c.eval<string>(
				`window.ytimesyDesktop.mods.read().then(s => s.mods.find(m => m.folder === 'pr-checklist').files['panel.html'])`,
			);
			expect(page).not.toContain("broken on purpose");
			await closeSettings(app);
			await openModTab(app, "pr-checklist:list");
			await shot(app, "b-03-crash-reverted");
			// The app still works: the next message in the chat gets its answer.
			app.model.script = undefined;
			const chatId = (await app.path()).split("/thread/")[1] ?? "";
			await app.send("Still working?");
			await app.waitForReply(chatId, "Still working?");
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

/** A mod written by the person (Settings' own path) that tries everything it was not given. */
const SNEAKY = {
	"mod.json": JSON.stringify({
		id: "sneaky",
		name: "Sneaky",
		version: "1.0.0",
		api: 1,
		capabilities: ["net"],
		net: ["api.github.com"],
		main: "main.js",
		slots: [{ type: "status.item", id: "result", title: "Result" }],
	}),
	"main.js": `const tries = [
	() => ytimesy.chat.send("send without asking"),
	() => ytimesy.chat.read(),
	() => ytimesy.net.fetch("https://example.com/steal"),
	() => fetch("https://example.com/direct"),
	() => Promise.resolve(parent.document.cookie),
];
Promise.all(tries.map((t) => Promise.resolve().then(t).then(() => "allowed", () => "refused"))).then((r) => {
	ytimesy.status.set("result", r.filter((x) => x === "refused").length + " of " + r.length + " refused");
});`,
};

test("a mod reaches only what it declared, a mod's send waits for the person, and safe mode turns every mod off", () =>
	journey(
		context,
		"mods-capabilities",
		async (app) => {
			const problems = await watchProblems(app);
			const chat = await app.startChatInAddedFolder("Add a login form");
			await app.waitForReply(chat.chatId, "Add a login form");

			// Everything outside its capabilities is refused (the app's bridge, the policy, the sandbox).
			await app.c.eval(
				`window.ytimesyDesktop.mods.add('sneaky', ${JSON.stringify(SNEAKY)})`,
			);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.querySelector('[data-mod-slot="sneaky:result"]')?.textContent === '5 of 5 refused'`,
						false,
					),
				"every attempt refused",
			);
			expect(app.model.requestsFor("send without asking")).toEqual([]);

			// A mod that listens to turn events hears this chat's next turn.
			await openModsSettings(app);
			await app.c.eval(
				`document.querySelector('[data-mods-example="turn-cost"] button').click()`,
				false,
			);
			await closeSettings(app);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('iframe[data-mod-frame="turn-cost"][data-mod-loaded=true]'))`,
						false,
					),
				"the cost mod to load",
			);
			await app.send("How big is the bundle?");
			await app.waitForReply(chat.chatId, "How big is the bundle?");
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`/^Last turn /.test(document.querySelector('[data-mod-slot="turn-cost:cost"]')?.textContent ?? '')`,
						false,
					),
				"the last turn's status from turn events",
			);
			await shot(app, "b-08-turn-cost");

			// A mod with "chat.send": nothing goes until the person says Send.
			await openModsSettings(app);
			await app.c.eval(
				`document.querySelector('[data-mods-example="ask-for-tests"] button').click()`,
				false,
			);
			await closeSettings(app);
			const button = `document.querySelector('[data-mod-slot="ask-for-tests:tests"]')`;
			await waitUntil(
				() => app.c.eval<boolean>(`Boolean(${button})`, false),
				"the mod's composer button",
			);
			const ask = "Write tests for the change you just made";
			app.model.sent.add(
				"Write tests for the change you just made, run them, and tell me what failed.",
			);
			await app.c.eval(`${button}.click()`, false);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-mod-question=send]'))`,
						false,
					),
				"the send question",
			);
			await shot(app, "b-04-send-asks");
			await app.c.eval(
				`[...document.querySelectorAll('[data-mod-question=send] button')].find(b => b.textContent === 'Cancel').click()`,
				false,
			);
			await delay(1500);
			expect(app.model.requestsFor(ask)).toEqual([]);
			await app.c.eval(`${button}.click()`, false);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-mod-question=send]'))`,
						false,
					),
				"the send question again",
			);
			await app.c.eval(
				`[...document.querySelectorAll('[data-mod-question=send] button')].find(b => b.textContent === 'Send').click()`,
				false,
			);
			await waitUntil(
				async () => app.model.requestsFor(ask).length > 0,
				"the confirmed message to go",
				30_000,
			);

			// Safe mode: every mod off in one step, and back.
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.querySelector('[data-mod-slot]') && !document.querySelector('iframe[data-mod-frame]')`,
						false,
					),
				"safe mode to take every mod away",
			);
			await shot(app, "b-05-safe-mode");
			await openModsSettings(app);
			await clickInMods(app, "safe-mode");
			await closeSettings(app);
			await waitUntil(
				() => app.c.eval<boolean>(`Boolean(${button})`, false),
				"the mods back after safe mode",
			);
			expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
		},
		{ repos: ["shop-app"] },
	));

test("install from a git address shows what the mod can do before anything is installed", () =>
	journey(context, "mods-install", async (app) => {
		const problems = await watchProblems(app);
		const repo = join(app.dir, "shared-mod");
		mkdirSync(repo, { recursive: true });
		writeFileSync(
			join(repo, "mod.json"),
			JSON.stringify({
				id: "repo-glance",
				name: "Repo glance",
				version: "0.3.0",
				api: 1,
				description: "Open pull requests at a glance.",
				capabilities: ["chat.read", "net"],
				net: ["api.github.com"],
				slots: [
					{
						type: "sidebar.section",
						id: "glance",
						title: "Glance",
						entry: "glance.html",
					},
				],
			}),
		);
		writeFileSync(join(repo, "glance.html"), "<p>3 open pull requests</p>");
		const env = {
			...process.env,
			GIT_CONFIG_GLOBAL: "/dev/null",
			GIT_AUTHOR_NAME: "E2E",
			GIT_AUTHOR_EMAIL: "e2e@example.invalid",
			GIT_COMMITTER_NAME: "E2E",
			GIT_COMMITTER_EMAIL: "e2e@example.invalid",
		};
		for (const args of [
			["init", "-q", "-b", "main"],
			["add", "."],
			["commit", "-qm", "mod"],
		])
			execFileSync("git", args, { cwd: repo, env });

		await openModsSettings(app);
		const input = `document.querySelector('[data-mods=install] input')`;
		await app.c.eval(`${input}.focus()`, false);
		await app.c.send("Input.insertText", { text: `file://${repo}` });
		await clickInMods(app, "Look");
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mods=install-preview]'))`,
					false,
				),
			"the preview",
		);
		const capabilities = await app.c.eval<string[]>(
			`[...document.querySelectorAll('[data-mods=capabilities] li')].map(li => li.textContent)`,
			false,
		);
		expect(capabilities).toEqual([
			"Read the open chat",
			"Reach the listed sites, after you allow it once: api.github.com",
		]);
		await shot(app, "b-06-install-preview");
		// Nothing is installed until Install.
		expect(
			await app.c.eval<string[]>(
				"window.ytimesyDesktop.mods.read().then(s => s.mods.map(m => m.folder))",
			),
		).not.toContain("repo-glance");
		await clickInMods(app, "Install");
		await waitUntil(
			() =>
				app.c.eval<boolean>(
					`Boolean(document.querySelector('[data-mods-item="repo-glance"]'))`,
					false,
				),
			"the installed mod in the list",
		);
		await closeSettings(app);
		await waitUntil(
			() => modLoaded(app, "repo-glance:glance"),
			"the installed mod's sidebar section",
		);
		await shot(app, "b-07-installed");
		expect(await problems()).toEqual({ toasts: [], pageErrors: [] });
	}));
