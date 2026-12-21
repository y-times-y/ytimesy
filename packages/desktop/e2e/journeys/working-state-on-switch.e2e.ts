import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// A person's report (beta.8): with a draft typed in a chat that is still
// working, switching to another chat and back showed it as done for a moment,
// then working again. A running turn must never show as done.
const SAMPLER = (chatId: string) => `(() => {
	window.__samples = [];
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
					`round ${round + 1}: a sample showed done or no Stop:\n${runs(list).join("\n")}`,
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
