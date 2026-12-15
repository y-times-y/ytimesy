import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report: fixing a Premiere Pro MCP server (a Node server, no web
// page anywhere), the agent in a chat on This computer started a dev server
// and opened localhost in the built-in browser, and the Browser panel popped
// open. The rule: the browser shows up only when the task needs it. A server
// starting opens nothing; the agent's navigation for a UI check opens the
// Browser tab; a navigation while the person looks at another tab only raises
// a small indicator they can click.

/** What the right side shows: the panel open or not, its tab, the Browser panel, the indicator. */
function sidePanel(app: Desktop) {
	return app.c.eval<{
		open: boolean;
		tab: string;
		browser: boolean;
		indicator: boolean;
	}>(
		`(() => ({
			open: document.querySelector('.workspace-inspector-toggle')?.getAttribute('aria-expanded') === 'true',
			tab: (document.querySelector('.inspector-side-tab[data-active="true"]')?.textContent ?? 'overview').trim(),
			browser: Boolean(document.querySelector('#workspace-inspector:not([aria-hidden="true"]) section[aria-label="Browser"]')),
			indicator: Boolean(document.querySelector('.browser-in-use')?.getClientRects().length),
		}))()`,
		false,
	);
}

async function closeSidePanel(app: Desktop) {
	if ((await sidePanel(app)).open)
		await app.c.eval(
			`document.querySelector('.workspace-inspector-toggle')?.click()`,
			false,
		);
	await delay(300);
}

/** Opens the side panel on Files, as a person picks it from the + menu. */
async function openFilesTab(app: Desktop) {
	if (!(await sidePanel(app)).open)
		await app.c.eval(
			`document.querySelector('.workspace-inspector-toggle')?.click()`,
			false,
		);
	await delay(400);
	// The + menu opens from the keyboard as from a press.
	await app.c.eval(
		`(() => { const t = document.querySelector('.inspector-new-tab'); t.focus(); t.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); })()`,
		false,
	);
	await delay(400);
	await app.c.eval(
		`[...document.querySelectorAll('.inspector-view-menu [role="menuitem"]')].find(e => e.textContent.trim().startsWith('Files'))?.click()`,
		false,
	);
	await delay(400);
}

/** A tiny web page on a free port of this computer (never 9333, 3000 or 3100). */
async function startPage(): Promise<{ url: string; server: Server }> {
	const server = createServer((_request, response) => {
		response.writeHead(200, { "content-type": "text/html" });
		response.end(
			"<!doctype html><title>Pricing</title><h1>Pricing</h1><button>Buy</button>",
		);
	});
	await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
	const { port } = server.address() as AddressInfo;
	return { url: `http://127.0.0.1:${port}/`, server };
}

test("a task that starts a dev server and runs its tests never opens the browser", () =>
	journey(
		context,
		"browser-server-only",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Fix the MCP server and run its tests";
			// As a model fixing a Node server does: start it (it stops by itself after
			// 8 s, so the chat goes idle), run the tests, answer.
			app.model.script = (request) => {
				if (!request.lastUser.includes(ask)) return undefined;
				if (request.toolsSince === 0)
					return {
						tool: {
							name: "bash",
							input: {
								command: `node -e "require('http').createServer((q,s)=>s.end('ok')).listen(0,'127.0.0.1',function(){console.log('listening on '+this.address().port)});setTimeout(()=>process.exit(0),8000)"`,
								background: true,
							},
						},
					};
				if (request.toolsSince === 1)
					return {
						tool: {
							name: "bash",
							input: { command: "echo 'tests: 3 passed'" },
						},
					};
				return undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask, 90_000);
			const wrong: string[] = [];
			// The model had the browser and chose not to use it: the app adds nothing.
			const offered = app.model.requestsFor(ask)[0]?.tools ?? [];
			if (!offered.includes("browser_open"))
				wrong.push(
					`the turn was not offered the browser (${offered.join(", ")})`,
				);
			await delay(1500);
			const side = await sidePanel(app);
			if (side.browser) wrong.push("the Browser panel opened");
			if (side.tab.includes("Browser")) wrong.push("the Browser tab is active");
			if (side.indicator) wrong.push("the browser indicator shows");
			const { toasts, pageErrors } = await app.problems();
			if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
			if (pageErrors.length)
				wrong.push(`page errors: ${pageErrors.join(" | ")}`);
			expect(wrong).toEqual([]);
		},
		{ repos: ["build-app"] },
	));

test("@mac the agent's navigation for a UI check opens the Browser tab; one while the person looks at Files only shows the indicator, which opens it", async () => {
	const page = await startPage();
	try {
		await journey(
			context,
			"browser-ui-check",
			async (app) => {
				await app.addProjectFromFolder();
				const wrong: string[] = [];
				const visibility = await app.c.eval<string>(
					"document.visibilityState",
					false,
				);
				const navigate = (ask: string) => {
					app.model.script = (request) => {
						if (!request.lastUser.includes(ask)) return undefined;
						if (request.toolsSince === 0)
							return {
								tool: { name: "browser_open", input: { url: page.url } },
							};
						return undefined;
					};
				};

				// 1. A UI check with the side panel closed: the Browser tab opens.
				const check = "Check the pricing page renders";
				navigate(check);
				const { chatId } = await app.startChat(check);
				await closeSidePanel(app);
				await app.waitForReply(chatId, check, 90_000);
				const opened =
					app.model.requestsFor(check).at(-1)?.lastToolResult ?? "";
				if (!/Pricing/.test(opened))
					wrong.push(
						`the page did not open for the agent: ${opened.slice(0, 200)}`,
					);
				const first = await sidePanel(app);
				if (!first.open || !first.browser)
					wrong.push(
						`after the UI check the Browser tab is not shown (visibility ${visibility}): ${JSON.stringify(first)}`,
					);

				// 2. The person moves to Files; the agent navigates again in a new turn:
				// Files stays, and nothing takes focus.
				await openFilesTab(app);
				const before = await sidePanel(app);
				if (!before.tab.includes("Files"))
					wrong.push(`could not open Files: ${JSON.stringify(before)}`);
				const again = "Check the pricing page once more";
				navigate(again);
				await app.send(again);
				await app.waitForReply(chatId, again, 90_000);
				await delay(800);
				const during = await sidePanel(app);
				if (!during.tab.includes("Files"))
					wrong.push(
						`the background navigation switched the tab: ${JSON.stringify(during)}`,
					);
				if (during.browser)
					wrong.push("the background navigation showed the Browser panel");
				// Nothing took keyboard focus into the browser's page.
				const focusInBrowser = await app.c.eval<boolean>(
					"Boolean(document.activeElement?.closest('section[aria-label=\"Browser\"]'))",
					false,
				);
				if (focusInBrowser) wrong.push("focus moved into the Browser panel");
				// 3. The indicator, clicked, opens the Browser tab.
				const third = "Look at the pricing page a third time";
				{
					app.model.script = (request) => {
						if (!request.lastUser.includes(third)) return undefined;
						if (request.toolsSince === 0)
							return {
								tool: { name: "browser_open", input: { url: page.url } },
							};
						// The turn stays running after the page opened.
						return {
							text: `Echo: ${third}`,
							until: new Promise((done) => setTimeout(done, 8000)),
						};
					};
					await app.send(third);
					let shown = await sidePanel(app);
					const end = Date.now() + 20_000;
					while (!shown.indicator && Date.now() < end) {
						await delay(300);
						shown = await sidePanel(app);
					}
					if (!shown.indicator)
						wrong.push(
							`no indicator during a running turn's out-of-sight navigation: ${JSON.stringify(shown)}`,
						);
					else {
						await app.c.eval(
							`document.querySelector('.browser-in-use')?.click()`,
							false,
						);
						await delay(600);
						const after = await sidePanel(app);
						if (!after.browser || after.indicator)
							wrong.push(
								`the indicator did not open the Browser tab: ${JSON.stringify(after)}`,
							);
					}
					await app.waitForReply(chatId, third, 90_000);
				}
				const { toasts, pageErrors } = await app.problems();
				if (toasts.length) wrong.push(`toasts: ${toasts.join(" | ")}`);
				if (pageErrors.length)
					wrong.push(`page errors: ${pageErrors.join(" | ")}`);
				expect(wrong).toEqual([]);
			},
			{ repos: ["build-app"] },
		);
	} finally {
		page.server.close();
	}
});
