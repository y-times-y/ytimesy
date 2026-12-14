import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
import { expect, inject, test } from "vitest";
import {
	capabilityModels,
	parseDeviceCapabilities,
} from "../../../../src/domain/local-capabilities";
import { parseLocalRouteId } from "../../../../src/domain/local-route";
import {
	CLAUDE_SIGNED_OUT_FILE,
	CLAUDE_USAGE_LIMIT,
	type Desktop,
	type DesktopOptions,
	journey,
	type ModelRequest,
} from "../harness";

const context = inject("e2e");

// The login matrix (the owner's bug of 2026-12-14 and its class: two parts
// of the app answering "which models can this computer run" differently).
// For each login setup on the computer, every surface that answers it must
// agree, and runs must succeed where they should:
// - the composer's model picker on this computer,
// - the web view of the computer (what the server holds of it, listed by the
//   same function the web's picker uses),
// - the project's Super agent: list_models, retry_thread, start_thread.
// Scripted model and fake CLIs only: no real plan is used.

type Setup = {
	readonly name: string;
	readonly options: DesktopOptions;
	/** What the person did on the computer before the journey (keys taken off, a sign-out). */
	readonly prepare: (app: Desktop) => Promise<void>;
	/** The login sections every surface offers (provider ids). */
	readonly sources: readonly string[];
	/** The source a thread and the Super agent run on; null: nothing can run. */
	readonly runOn: string | null;
	/** A plan at its usage limit: threads cannot run, the tools say so with its reset. */
	readonly limited?: RegExp;
};

const dropKey = async (app: Desktop) => {
	await app.c.eval(
		"window.ytimesyDesktop.local.setModelKey('anthropic', null)",
	);
	await delay(1500);
};
const signOutClaude = async (app: Desktop) => {
	writeFileSync(join(app.home, CLAUDE_SIGNED_OUT_FILE), "");
	await app.c.eval("window.ytimesyDesktop.local.checkClaudeCode()");
	await delay(1500);
};
const waitForProviders = async (app: Desktop, want: readonly string[]) => {
	const end = Date.now() + 60_000;
	let providers: string[] = [];
	while (Date.now() < end) {
		providers =
			(
				await app.c
					.eval<{ providers?: string[] }>(
						"window.ytimesyDesktop.local.status()",
					)
					.catch(() => ({ providers: [] }))
			).providers ?? [];
		if ([...providers].sort().join() === [...want].sort().join()) return;
		await delay(500);
	}
	throw new Error(
		`The computer's logins are ${JSON.stringify(providers)}, not ${JSON.stringify(want)}`,
	);
};

const SETUPS: readonly Setup[] = [
	{
		name: "Claude Code only",
		options: { claudeCode: true },
		prepare: async (app) => {
			await dropKey(app);
			await waitForProviders(app, ["claude-code"]);
		},
		sources: ["claude-code"],
		runOn: "claude-code",
	},
	{
		name: "Codex CLI only",
		options: { codexCli: true },
		prepare: async (app) => {
			await dropKey(app);
			await waitForProviders(app, ["codex"]);
		},
		sources: ["codex"],
		runOn: "codex",
	},
	{
		name: "an API key only",
		options: {},
		prepare: async (app) => waitForProviders(app, ["anthropic"]),
		sources: ["anthropic"],
		runOn: "anthropic",
	},
	{
		name: "Claude Code signed out (an expired login), with an API key",
		options: { claudeCode: true },
		prepare: async (app) => {
			await signOutClaude(app);
			await waitForProviders(app, ["anthropic"]);
		},
		sources: ["anthropic"],
		runOn: "anthropic",
	},
	{
		name: "the Claude plan at its usage limit",
		options: { claudeCode: true },
		prepare: async (app) => {
			await dropKey(app);
			await waitForProviders(app, ["claude-code"]);
		},
		sources: ["claude-code"],
		runOn: "claude-code",
		limited: /Claude plan hit its usage limit; it resets in/,
	},
	{
		name: "no login at all",
		options: {},
		prepare: async (app) => {
			await dropKey(app);
			await waitForProviders(app, []);
		},
		sources: [],
		runOn: null,
	},
];

/** The web view of this computer: the server's stored report, listed by the web's own function. */
async function webSources(app: Desktop) {
	const deviceId = (
		await app.c.eval<{ deviceId?: string | null }>(
			"window.ytimesyDesktop.local.status()",
		)
	).deviceId;
	const db = new pg.Client({ connectionString: context.databaseUrl });
	await db.connect();
	try {
		const row = (
			await db.query<{ capabilities: unknown }>(
				"select capabilities from local_device where id = $1",
				[deviceId],
			)
		).rows[0];
		const caps = parseDeviceCapabilities(row?.capabilities);
		return [
			...new Set(
				(caps ? capabilityModels(caps) : []).map((model) => model.provider),
			),
		].sort();
	} finally {
		await db.end();
	}
}

async function requestWhere(
	app: Desktop,
	what: string,
	match: (request: ModelRequest) => boolean,
	ms = 90_000,
) {
	const end = Date.now() + ms;
	for (;;) {
		const found = app.model.requests.find(match);
		if (found) return found;
		if (Date.now() > end)
			throw new Error(
				`No model request ${what}. Requests: ${JSON.stringify(
					app.model.requests.map((r) => ({
						lastUser: r.lastUser.slice(-120),
						toolsSince: r.toolsSince,
						lastToolResult: r.lastToolResult.slice(0, 300),
					})),
				)}`,
			);
		await delay(500);
	}
}

async function stateOf(
	app: Desktop,
	chatId: string,
	states: string[],
	ms = 90_000,
) {
	const end = Date.now() + ms;
	let state = "";
	while (Date.now() < end) {
		state = (await app.chats()).find((chat) => chat.id === chatId)?.state ?? "";
		if (states.includes(state)) return state;
		await delay(500);
	}
	return state;
}

/** The providers a list_models answer names (its route ids). */
const listedProviders = (text: string) =>
	[
		...new Set(
			[...text.matchAll(/^- (\S+) /gm)]
				.map((match) => parseLocalRouteId(match[1] ?? "")?.provider)
				.filter((provider): provider is NonNullable<typeof provider> =>
					Boolean(provider),
				),
		),
	].sort();

for (const setup of SETUPS)
	test(`login matrix: ${setup.name}: the composer, the web view of the computer and the Super agent's tools agree, and runs succeed where they should`, () =>
		journey(
			context,
			`login-matrix-${setup.name.replace(/[^a-z]+/gi, "-").toLowerCase()}`,
			async (app) => {
				await setup.prepare(app);
				const project = await app.addProjectFromFolder();
				const fail = "Deploy the preview";
				const ask = "Check the models, retry and start";
				const retry = "Your last turn failed. Retry it";
				let threadId = "pending";
				app.model.script = (request) => {
					if (!request.lastUser.includes(ask)) {
						if (
							request.lastUser.includes(fail) &&
							!request.lastUser.includes(retry) &&
							request.toolsSince === 0
						)
							return { status: 400 };
						return undefined;
					}
					if (request.toolsSince === 0)
						return { tool: { name: "list_models", input: {} } };
					if (request.toolsSince === 1)
						return { tool: { name: "retry_thread", input: { id: threadId } } };
					if (request.toolsSince === 2)
						return {
							tool: {
								name: "start_thread",
								input: { title: "Footer", brief: "Add a footer with the year" },
							},
						};
					return { text: `Super agent done: ${request.lastToolResult}` };
				};

				// Surface 1: the composer's picker on this computer.
				await app.openSidebar();
				const composer = await app.composerSources();
				expect(composer, "the composer's model picker").toEqual([
					...setup.sources,
				]);
				// Surface 2: the web view of the computer.
				const web = await (async () => {
					const end = Date.now() + 60_000;
					let last: string[] = [];
					while (Date.now() < end) {
						last = await webSources(app);
						if (last.join() === [...setup.sources].sort().join()) break;
						await delay(2000);
					}
					return last;
				})();
				expect(web, "the web view of the computer").toEqual(
					[...setup.sources].sort(),
				);
				if (!setup.runOn) return;

				// A thread that failed on its last turn (a refused request, or the plan's limit).
				const first = setup.limited ? `${fail} ${CLAUDE_USAGE_LIMIT}` : fail;
				const thread = await app.startChat(first, {
					folder: "shop-app",
					source: setup.runOn,
				});
				threadId = thread.chatId;
				expect(await stateOf(app, threadId, ["failed", "idle"])).toBe("failed");

				// Surfaces 3-5: the Super agent's tools.
				await app.openSuperAgent(project.id);
				await app.pickModel(0, setup.runOn);
				await app.send(ask);
				const listed = await requestWhere(
					app,
					"carrying list_models's result",
					(r) => r.lastUser.includes(ask) && r.toolsSince === 1,
				);
				expect(listedProviders(listed.lastToolResult), "list_models").toEqual([
					...setup.sources,
				]);
				const retried = await requestWhere(
					app,
					"carrying retry_thread's result",
					(r) => r.lastUser.includes(ask) && r.toolsSince === 2,
				);
				const started = await requestWhere(
					app,
					"carrying start_thread's result",
					(r) => r.lastUser.includes(ask) && r.toolsSince === 3,
				);
				for (const said of [
					listed.lastToolResult,
					retried.lastToolResult,
					started.lastToolResult,
				]) {
					expect(said).not.toMatch(/No model is connected/);
					expect(said).not.toMatch(/cannot be run here/);
				}
				if (setup.limited) {
					expect(listed.lastToolResult).toMatch(setup.limited);
					expect(retried.lastToolResult).toMatch(/^Not retried: /);
					expect(retried.lastToolResult).toMatch(setup.limited);
					expect(started.lastToolResult).toMatch(/^Not started: /);
					expect(await stateOf(app, threadId, ["failed"], 5000)).toBe("failed");
					return;
				}
				expect(retried.lastToolResult).toContain(`Retrying "${fail}"`);
				expect(started.lastToolResult).toContain('Started "Footer"');
				// Both runs go through on the computer.
				await requestWhere(app, "of the retried thread's turn", (r) =>
					r.lastUser.includes(retry),
				);
				expect(await stateOf(app, threadId, ["idle"])).toBe("idle");
				await requestWhere(app, "of the started thread's turn", (r) =>
					r.lastUser.includes("Add a footer with the year"),
				);
			},
			{ repos: ["shop-app"], ...setup.options },
		));
