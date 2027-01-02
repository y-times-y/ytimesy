import { setTimeout as delay } from "node:timers/promises";
import { inject, test } from "vitest";
import { knownBugJourney } from "../harness";

const context = inject("e2e");

const FIRST = "Plan a login form for the settings page";
const FOLLOW_UP = "Build the form component";

// Known bug on main: after a follow-up in a chat on this computer, the
// Threads list shows the chat twice, once as the local chat (its folder's
// project) and once as a cloud row under another project. Fix lands
// separately: switch test.fails to test then.
test.fails("a person follows up in a chat on this computer: the Threads list keeps one row for it", () =>
	knownBugJourney(
		context,
		"one-row-per-thread",
		"one local chat listed twice in Threads after a follow-up",
		async (app, bugCheck) => {
			const rowsOf = (chatId: string) =>
				app.c.eval<string[]>(
					`[...document.querySelectorAll('[data-section=threads] li.sidebar-chat-row[data-chat-id="${chatId}"]')].map(r => r.innerText.replace(/\\s+/g, ' ').trim())`,
					false,
				);
			const chat = await app.startChatInAddedFolder(FIRST);
			await app.waitForReply(chat.chatId, FIRST);
			await app.openSidebar();
			await delay(1000);
			const afterFirst = await rowsOf(chat.chatId);
			if (afterFirst.length !== 1)
				throw new Error(
					`Expected one row after the first message: ${JSON.stringify(afterFirst)}`,
				);
			await app.send(FOLLOW_UP);
			await app.waitForReply(chat.chatId, FOLLOW_UP);
			await app.openSidebar();
			await delay(1000);
			const afterFollowUp = await rowsOf(chat.chatId);
			bugCheck(
				afterFollowUp.length === 1,
				`${afterFollowUp.length} rows: ${JSON.stringify(afterFollowUp)}`,
			);
		},
		{ repos: ["shop-app"] },
	));
