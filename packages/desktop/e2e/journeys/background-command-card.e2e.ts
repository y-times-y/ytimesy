import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

async function until(what: string, app: Desktop, code: string, ms = 45_000) {
	const end = Date.now() + ms;
	while (!(await app.c.eval<boolean>(`Boolean(${code})`, false))) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(150);
	}
}

// The owner, 2026-12-26: a command's end looked like a message they had typed.
// They want to see at once whether it finished or failed.
test("a background command that finished and one that failed each show as a card that says so", () =>
	journey(
		context,
		"background-command-card",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Run the tests and the build in the background";
			const commands = [
				"sleep 4; test -d . && echo '42 passed'",
				"sleep 8; ./build.sh",
			];
			app.model.script = (request) => {
				const command = request.lastUser.includes(ask)
					? commands[request.toolsSince]
					: undefined;
				return command
					? { tool: { name: "bash", input: { command, background: true } } }
					: undefined;
			};
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask);
			const card = (outcome: string) =>
				`document.querySelector('[data-event="command"][data-outcome="${outcome}"]')`;
			await until("the finished card", app, card("finished"));
			await until("the failed card", app, card("failed"));
			await app.waitForState(chatId, "idle", 30_000);
			const text = (outcome: string) =>
				app.c.eval<string>(`${card(outcome)}.innerText`, false);
			expect(await text("finished")).toMatch(/Test suite\s+Finished/);
			expect(await text("failed")).toMatch(
				/Build\s+Failed[\s\S]*No such file or directory/,
			);
			expect(
				await app.c.eval<string>(
					`[...document.querySelectorAll('.session-message[data-role="user"]')].map((e) => e.innerText.trim()).join("|")`,
					false,
				),
				"only what the person typed",
			).toBe(ask);
			await app.shot("background-command-card");
			await app.c.eval(
				`${card("failed")}.querySelector("summary").click()`,
				false,
			);
			await delay(300);
			expect(await text("failed")).toContain("Exit 127");
			await app.shot("background-command-card-open");
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{ repos: ["card-app"] },
	));

// The owner, 2026-12-26: with the sidebar open, a long command's card was wider
// than the chat and slid under the sidebar, its mark and name cut off.
test("a long command's card stays inside the chat column in a narrow window", () =>
	journey(
		context,
		"background-command-card-narrow",
		async (app) => {
			await app.addProjectFromFolder();
			const ask = "Watch the build in the background";
			const command = `sleep 3; for i in $(seq 1 3); do state=$(printf '%s' "the build is still running, look again in a moment"); echo "$state $i"; done`;
			app.model.script = (request) =>
				request.lastUser.includes(ask) && !request.toolsSince
					? { tool: { name: "bash", input: { command, background: true } } }
					: undefined;
			await app.c.send("Emulation.setDeviceMetricsOverride", {
				width: 900,
				height: 800,
				deviceScaleFactor: 0,
				mobile: false,
			});
			const { chatId } = await app.startChat(ask);
			await app.waitForReply(chatId, ask);
			const card = `document.querySelector('[data-event="command"]')`;
			await until("the card", app, card);
			await app.waitForState(chatId, "idle", 30_000);
			// A project that is also in the cloud gives the row the restore icon's
			// slot (ConversationRecoverySlot), which this folder's project does not.
			await app.c.eval(
				`(() => { const slot = document.createElement("div"); slot.className = "conversation-recovery"; ${card}.closest("li").append(slot); })()`,
				false,
			);
			await delay(300);
			await app.shot("background-command-card-narrow");
			const { inside, detail } = await app.c.eval<{
				inside: boolean;
				detail: string;
			}>(
				`(() => {
					const box = (element) => { const r = element.getBoundingClientRect(); return [Math.round(r.left), Math.round(r.right)]; };
					const row = box(${card}.closest("li"));
					const own = box(${card});
					return { inside: own[0] >= row[0] && own[1] <= row[1] && own[0] - row[0] < 4, detail: JSON.stringify({ row, own }) };
				})()`,
				false,
			);
			expect(inside, detail).toBe(true);
			await app.c.send("Emulation.clearDeviceMetricsOverride", {});
		},
		{ repos: ["narrow-app"] },
	));

// The owner, 2026-12-26: clicking an image an agent named said "No image
// preview for files here."
test("an image an agent names opens when it is clicked, also a screenshot in a temporary folder", async () => {
	// Not os.tmpdir(): the journeys give the app a temporary folder of its own.
	const folder = mkdtempSync("/tmp/yt-shot-");
	const image = join(folder, "after.png");
	writeFileSync(
		image,
		readFileSync(new URL("../../dmg/background.png", import.meta.url)),
	);
	try {
		await journey(
			context,
			"image-mention-opens",
			async (app) => {
				await app.addProjectFromFolder();
				const ask = "Take a screenshot";
				app.model.script = (request) =>
					request.lastUser.includes(ask)
						? { text: `Done. The screenshot is \`${image}\`.` }
						: undefined;
				await app.startChat(ask);
				const mention = `[...document.querySelectorAll('[data-slot=message] button, .session-timeline button')].find((e) => e.textContent.includes("after.png"))`;
				await until("the mention", app, mention);
				await app.c.eval(`${mention}.click()`, false);
				await until(
					"the image",
					app,
					`(() => { const image = document.querySelector(".file-image-preview img"); return image && image.complete && image.naturalWidth > 0; })()`,
					15_000,
				);
				await app.shot("image-mention-opens");
				const { toasts, pageErrors } = await app.problems();
				expect(toasts).toEqual([]);
				expect(pageErrors).toEqual([]);
			},
			{ repos: ["shot-app"] },
		);
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
});
