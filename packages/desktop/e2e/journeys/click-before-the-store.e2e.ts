/**
 * A page asks for its open chat before this computer's store has opened: the
 * server answers with an empty view and its own default model. A click in that
 * moment joined the same early read, so the chat stayed empty on the wrong
 * model until something else read it (CI, 2026-12-29).
 */
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";

const context = inject("e2e");

test("a chat of this computer clicked while the page still loads opens with its messages and its own model", () =>
	journey(
		context,
		"click-before-the-store",
		async (app) => {
			const { chatId, model } = await app.startChatInAddedFolder(
				"Hello there",
				{
					source: "claude-code",
					model: 1,
				},
			);
			await app.waitForReply(chatId, "Hello there");
			const wrong: unknown[] = [];
			for (const wait of [0, 60, 200, 40, 250, 60, 120, 200, 60, 250]) {
				await app.c.eval("window.__before = true", false);
				await app.c.send("Page.reload");
				const row = `document.querySelector('li.sidebar-chat-row[data-chat-id="${chatId}"] button.sidebar-chat')`;
				const end = Date.now() + 30_000;
				while (Date.now() < end) {
					const there = await app.c
						.eval<boolean>(
							`!window.__before && !!document.querySelector('.composer-input') && !!${row}`,
							false,
						)
						.catch(() => false);
					if (there) break;
					await delay(15);
				}
				await delay(wait);
				await app.c.eval(`${row}?.click()`, false);
				await delay(3_000);
				const shown = await app.c.eval<{ messages: number; model: string }>(
					`({ messages: document.querySelectorAll('[data-role=user]').length, model: (document.querySelector('#session-harness-select')?.textContent || '').trim() })`,
					false,
				);
				if (shown.messages !== 1 || !shown.model.includes(model))
					wrong.push({ wait, ...shown });
			}
			expect(wrong).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
