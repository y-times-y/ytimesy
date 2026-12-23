import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";
import { eventually } from "../move";

const context = inject("e2e");

// Found 2026-12-23: a new chat on this computer with no folder yet refuses the
// send with "Choose a folder for this chat." The box then held the message
// twice, and its attachment twice.

const BOX = `[...document.querySelectorAll('.session-composer textarea')].find((e) => e.offsetParent)`;
const ASKS = `[...document.querySelectorAll('.session-composer [role=alert]')].some((e) => e.innerText.includes('Choose a folder for this chat.'))`;
const composer = (app: Desktop) =>
	app.c.eval<{ text: string; focused: boolean; files: number }>(
		`(() => {
			const box = ${BOX};
			return {
				text: box.value,
				focused: document.activeElement === box,
				files: document.body.innerText.split("notes.txt").length - 1,
			};
		})()`,
		false,
	);

test("a send refused for want of a folder keeps the message and its file once, and goes once a folder is there", () =>
	journey(
		context,
		"no-folder-send",
		async (app) => {
			const page = <T>(code: string) => app.c.eval<T>(code, false);
			await app.openSidebar();
			await page(`document.querySelector('.sidebar-section-add')?.click()`);
			await delay(2500);
			await page(
				`(() => {
					const input = document.querySelector('.session-composer input[type=file]');
					const data = new DataTransfer();
					data.items.add(new File(["remember the milk"], "notes.txt", { type: "text/plain" }));
					input.files = data.files;
					input.dispatchEvent(new Event("change", { bubbles: true }));
				})()`,
			);
			const text = "Hello with a file";
			await page(`${BOX}.focus()`);
			await app.c.send("Input.insertText", { text });
			await delay(500);
			const before = await composer(app);
			expect(before).toEqual({ text, focused: true, files: 1 });
			for (const round of ["once", "twice"]) {
				await app.typeEnter();
				await eventually(() => page<boolean>(ASKS), "the ask for a folder");
				await delay(500);
				expect(await composer(app), `refused ${round}`).toEqual(before);
			}
			// The folder is there now: the same box sends, and asks no more.
			await app.addProjectFromFolder();
			await delay(1500);
			expect(await page<boolean>(ASKS), "still asks for a folder").toBe(false);
			const next = "Hello in the folder";
			const { chatId } = await app.startChat(next, { folder: "shop-app" });
			await app.waitForReply(chatId, next);
		},
		{ repos: ["shop-app"] },
	));
