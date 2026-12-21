import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

// The other side of the beta.8 report (seen as a failing mods journey on a slow
// CI machine): a chat that ended while the person had another chat open showed
// as working for a moment when they came back, because the view held from
// while it ran was laid over the store, which already listed it as ended.
const SAMPLER = (chatId: string) => `(() => {
	window.__samples = [];
	window.__sampleTimer && clearInterval(window.__sampleTimer);
	const take = (why) => {
		const row = document.querySelector('li.sidebar-chat-row[data-variant=thread][data-chat-id="${chatId}"]');
		window.__samples.push({
			t: Math.round(performance.now()),
			open: location.pathname.endsWith(${JSON.stringify(chatId)}),
			group: row?.closest('.sidebar-thread-group[data-group-name]')?.getAttribute('data-group-name') ?? null,
			stop: Boolean(document.querySelector('[data-control=stop]')),
		});
	};
	window.__sampleTimer = setInterval(take, 20);
	new MutationObserver(take).observe(document.body, { subtree: true, childList: true, attributes: true });
})()`;

type Sample = { t: number; open: boolean; group: string | null; stop: boolean };

test("a chat that ended while another was open never shows as working when it is opened again", () =>
	journey(
		context,
		"finished-chat-on-return",
		async (app) => {
			// A slow machine (a CI runner): the page runs several times slower than the store.
			await app.c.send("Emulation.setCPUThrottlingRate", {
				rate: Number(process.env.E2E_THROTTLE ?? 1),
			});
			const release = app.model.hold("Refactor the checkout");
			const a = await app.startChatInAddedFolder("Refactor the checkout");
			await app.waitForState(a.chatId, "running", 30_000);
			const other = await app.threadByTitle("Thread 1");

			// Away from it while it works (the page holds its view as running), then it ends.
			await app.clickThread(other);
			await delay(1000);
			release();
			await app.waitForState(a.chatId, "idle", 30_000);
			// Past the few seconds a held view is trusted without a read.
			await delay(7000);

			await app.c.eval(SAMPLER(a.chatId), false);
			await app.clickThread(a.chatId);
			await delay(3000);
			const list = await app.c.eval<Sample[]>("window.__samples", false);
			const bad = list.filter(
				(s) => s.open && (s.stop || s.group === "working"),
			);
			expect(
				bad.length,
				`opened again, the ended chat showed as working in ${bad.length} of ${list.length} samples (first at ${bad[0]?.t}, of ${list[0]?.t}..${list.at(-1)?.t})`,
			).toBe(0);
		},
		{ repos: ["shop-app"] },
	));
