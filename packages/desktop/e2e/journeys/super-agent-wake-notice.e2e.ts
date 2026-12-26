import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");

// Seen on CI (window-unseen): a thread's message wakes the Super agent for a
// moment. When the page caught that wake in its list, the person got a
// "Finished" notice for work they never asked for, titled with the wake's own
// internal text.
test("a Super agent's own wake shows no Finished notice; an answer the person asked it for does", () =>
	journey(
		context,
		"super-agent-wake-notice",
		async (app) => {
			const project = await app.addProjectFromFolder();
			await app.c.eval(
				`(() => { window.notices = []; document.hasFocus = () => false; window.Notification = class { static permission = "granted"; constructor(title, options) { window.notices.push(title + ": " + options?.body); } close() {} }; })()`,
				false,
			);
			const notices = () => app.c.eval<string[]>("window.notices", false);
			// A wake is still running when a second thread makes the page read its list again.
			const release = app.model.hold("ytimesy-child-event:y2:");
			const first = await app.startChat("Tidy the readme");
			await app.waitForReply(first.chatId, "Tidy the readme");
			await delay(3000);
			const second = await app.startChat("Fix the footer");
			await app.waitForReply(second.chatId, "Fix the footer");
			await delay(3000);
			release();
			await delay(6000);
			const threads = ["Tidy the readme: Finished", "Fix the footer: Finished"];
			expect(await notices()).toEqual(threads);

			await app.openSuperAgent(project.id);
			await app.send("What is going on?");
			await waitUntil(
				async () => (await notices()).length > threads.length,
				"the notice of the Super agent's answer",
			);
			expect(await notices()).toEqual([...threads, "Super agent: Finished"]);
		},
		{ repos: ["shop-app"] },
	));
