import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { lateEmptyRecord } from "../held-answers";

const context = inject("e2e");

// A person's report (beta.8): with a draft typed in a chat that is still
// working, switching to another chat and back showed it as done for a moment,
// then working again. A running turn must never show as done.
const SAMPLER = (chatId: string) => `(() => {
	window.__samples = [];
	window.__turnStatusTrace = [];
	window.__sampleTimer && clearInterval(window.__sampleTimer);
	const take = (why) => {
		const row = document.querySelector('li.sidebar-chat-row[data-variant=thread][data-chat-id="${chatId}"]');
		window.__samples.push({
			t: Math.round(performance.now()),
			why,
			open: location.pathname.endsWith(${JSON.stringify(chatId)}),
			group: row?.closest('.sidebar-thread-group[data-group-name]')?.getAttribute('data-group-name') ?? null,
			stop: Boolean(document.querySelector('[data-control=stop]')),
			send: Boolean(document.querySelector('[data-control=send]')),
		});
	};
	window.__sampleTimer = setInterval(() => take('tick'), 20);
	new MutationObserver(() => take('mut')).observe(document.body, { subtree: true, childList: true, attributes: true });
})()`;

type Sample = {
	t: number;
	why: string;
	open: boolean;
	group: string | null;
	stop: boolean;
	send: boolean;
};

async function samples(app: Desktop) {
	return app.c.eval<Sample[]>(`window.__samples`, false);
}

/** The samples as runs of the same state, for the failure message. */
function runs(list: Sample[]) {
	const out: string[] = [];
	let last = "";
	for (const s of list) {
		const key = `${s.open ? "open" : "away"} group=${s.group} stop=${s.stop}`;
		if (key !== last) out.push(`${s.t - (list[0]?.t ?? 0)}ms ${key}`);
		last = key;
	}
	return out;
}

/** What the page showed, and every writer of the open chat's status with its time (turn-status-trace.ts). */
async function told(app: Desktop, list: Sample[]) {
	const writers = await app.c.eval<string[]>(
		`window.__turnStatusTrace.splice(0)`,
		false,
	);
	return `${runs(list).join("\n")}\n(0ms is ${list[0]?.t})\nwho said so:\n${writers.join("\n")}`;
}

/** The opposite failure: a turn that ended leaves Working, in its row and in the open chat. */
async function leavesWorking(app: Desktop, chatId: string) {
	const look = () =>
		app.c.eval<{ group: string | null; stop: boolean }>(
			`({
				group: document.querySelector('li.sidebar-chat-row[data-variant=thread][data-chat-id="${chatId}"]')?.closest('.sidebar-thread-group[data-group-name]')?.getAttribute('data-group-name') ?? null,
				stop: Boolean(document.querySelector('[data-control=stop]')),
			})`,
			false,
		);
	const end = Date.now() + 15_000;
	let seen = await look();
	while ((seen.group === "working" || seen.stop) && Date.now() < end) {
		await delay(200);
		seen = await look();
	}
	expect(seen.stop, "no Stop once the turn ended").toBe(false);
	expect(seen.group, "the row left Working").not.toBe("working");
}

function wrong(list: Sample[]) {
	return list.filter((s) => s.group === "done" || (s.open && !s.stop));
}

test("a working chat never shows as done while it is switched away from and back with a draft typed", () =>
	journey(
		context,
		"working-state-on-switch",
		async (app) => {
			const release = app.model.hold("Refactor the checkout");
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			const other = await app.threadByTitle("Thread 1");

			// A draft typed in the working chat.
			await app.typeInComposer("my half written follow up");
			expect(await app.composerText()).toBe("my half written follow up");
			await app.c.eval(SAMPLER(a.chatId), false);

			for (let round = 0; round < 6; round++) {
				await app.c.eval(`window.__samples = []`, false);
				await app.clickThread(other);
				await delay([0, 30, 120, 400, 900, 60][round] ?? 0);
				await app.clickThread(a.chatId);
				await delay(3000);
				const list = await samples(app);
				const bad = wrong(list.filter((s) => s.open || s.group !== null));
				expect(
					bad.length,
					`round ${round + 1}: a sample showed done or no Stop:\n${await told(app, list)}`,
				).toBe(0);
				expect(
					await app.composerText(),
					`round ${round + 1}: the draft survived`,
				).toBe("my half written follow up");
			}
			release();
			await app.waitForState(a.chatId, "idle", 30_000);
		},
		{ repos: ["shop-app"] },
	));

// Found by the working-state simulation (tests/sim): a chat the server also
// knows (registered) still has the hub's "completed" of its last turn while
// this computer runs the next one (the server has not heard of it yet). That
// older status hid the running turn on a switch. The page's own hub store
// (the module the page loaded) is told "completed" as the server's push
// would tell it.
const HUB_SAYS = (chatId: string, turnStatus: string) => `(async () => {
	if (!window.__hubStore) {
		const urls = performance.getEntriesByType('resource').map((r) => r.name).filter((n) => /\\.js(\\?|$)/.test(n));
		for (const url of urls) {
			const text = await (await fetch(url)).text();
			if (!text.includes('noteHttpOk') || !text.includes('setRetry')) continue;
			const mod = await import(url);
			for (const value of Object.values(mod))
				if (value && typeof value.receive === 'function' && typeof value.turnStatus === 'function') window.__hubStore = value;
			if (window.__hubStore) break;
		}
	}
	if (!window.__hubStore) return 'no hub store';
	window.__hubStore.receive({ type: 'state', chats: { ${JSON.stringify(chatId)}: { turnStatus: ${JSON.stringify(turnStatus)} } } });
	return window.__hubStore.turnStatus(${JSON.stringify(chatId)}) === ${JSON.stringify(turnStatus)} ? 'told' : 'not kept';
})()`;

test("a running chat never shows as done when the hub still holds the last turn's completed", () =>
	journey(
		context,
		"working-state-hub-stale",
		async (app) => {
			const release = app.model.hold("Refactor the checkout");
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			const other = await app.threadByTitle("Thread 1");
			await app.c.eval(SAMPLER(a.chatId), false);

			for (let round = 0; round < 4; round++) {
				await app.c.eval(`window.__samples = []`, false);
				await app.clickThread(other);
				await delay(200);
				// The server's push for the turn before this one reaches the page now.
				const push = await app.c.eval<string>(HUB_SAYS(a.chatId, "completed"));
				expect(push, "the page's hub store took the push").toBe("told");
				await app.clickThread(a.chatId);
				await delay(3000);
				const list = await samples(app);
				const bad = wrong(list.filter((s) => s.open || s.group !== null));
				expect(
					bad.length,
					`round ${round + 1}: a sample showed done or no Stop:\n${await told(app, list)}`,
				).toBe(0);
			}
			release();
			await app.waitForState(a.chatId, "idle", 30_000);
		},
		{ repos: ["shop-app"] },
	));

// The picture of a Mac run, 2026-12-23: working, then done and no Stop for
// 50 ms just after the chat was opened, then working. Here one read of the chat
// misses this computer's store and gets the server's record from before the
// send, late: empty and idle. The page puts the sent message back into that
// view, which must not make it look as if the view knew of the message.
test("a running chat never shows as done when one read of it is answered by the server's empty record", () =>
	journey(
		context,
		"working-state-server-record",
		async (app) => {
			const release = app.model.hold("Refactor the checkout");
			const server = await lateEmptyRecord(app);
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			const other = await app.threadByTitle("Thread 1");
			expect(
				server.knows(a.chatId),
				"the server's empty record of the chat was read before the send",
			).toBe(true);
			await app.c.eval(SAMPLER(a.chatId), false);

			for (let round = 0; round < 4; round++) {
				await app.clickThread(other);
				await delay(200);
				await app.c.eval(`window.__samples = []`, false);
				const missed = app.missNextRead(a.chatId);
				const late = server.giveNext(a.chatId);
				await app.clickThread(a.chatId);
				await delay(3000);
				expect(missed(), "one read missed this computer's store").toBe(true);
				expect(late(), "that read got the server's empty record").toBe(true);
				const list = await samples(app);
				const bad = wrong(list.filter((s) => s.open || s.group !== null));
				const what = await told(app, list);
				console.log(
					`[e2e] round ${round + 1}: ${what}\nthe server itself answered: ${server.said.at(-1)}`,
				);
				expect(
					bad.length,
					`round ${round + 1}: a sample showed done or no Stop:\n${what}`,
				).toBe(0);
				expect(what, "the server's record reached the page").toMatch(
					/read .*"said":\["idle",0\]/,
				);
			}
			await server.stop();
			release();
			await app.waitForState(a.chatId, "idle", 30_000);
			await leavesWorking(app, a.chatId);
		},
		{ repos: ["shop-app"], slowApp: true },
	));

test("the app is quit while a chat runs: opened again, the chat is not left on Working", () =>
	journey(
		context,
		"working-state-app-quit",
		async (app) => {
			const release = app.model.hold("Refactor the checkout");
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			await app.restart();
			await app.openThread(a.chatId);
			const state = () =>
				app
					.chats()
					.then((all) => all.find((chat) => chat.id === a.chatId)?.state);
			const end = Date.now() + 30_000;
			while ((await state()) === "running" && Date.now() < end)
				await delay(300);
			expect(await state(), "the store ended the turn").not.toBe("running");
			await leavesWorking(app, a.chatId);
			release();
		},
		{ repos: ["shop-app"] },
	));
