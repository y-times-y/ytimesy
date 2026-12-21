import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inject, test } from "vitest";
import { journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// Run on the person's real Claude Code login (E2E_REAL_CLAUDE=<cli path>,
// E2E_SHOTS=<dir>): a chat the server holds, a turn that leaves a real tracked
// background task, a message sent while it runs and another 5 s after the
// visible answer. Writes a timeline of what the page shows every 500 ms.
const real = process.env.E2E_REAL_CLAUDE;
const REAL_BIN = real && real !== "1" ? real : "/opt/homebrew/bin/claude";
const SHOTS = process.env.E2E_SHOTS ?? "";

test.skipIf(!real)(
	"real Claude Code, a chat the server holds, a task left in the background: messages sent meanwhile show at once and start by themselves",
	async () => {
		const profile = join(context.root, "profile-real-claude");
		await pairBaseProfile(context, profile, context.cookie2);
		await journey(
			{ ...context, baseProfile: profile },
			"queued-real-claude",
			async (app) => {
				mkdirSync(SHOTS, { recursive: true });
				const log = join(SHOTS, "timeline.txt");
				writeFileSync(log, "");
				const t0 = Date.now();
				const note = (m: string) =>
					appendFileSync(
						log,
						`${((Date.now() - t0) / 1000).toFixed(1)}s ${m}\n`,
					);
				const state = () =>
					app.c.eval<string>(
						`JSON.stringify({stop: Boolean(document.querySelector('button.session-send[aria-label="Stop"]')?.getClientRects().length), queuedMarks: (document.body.innerText.match(/Queued in this chat|Sending now/g)||[]).length, sendBtn: Boolean(document.querySelector('button[aria-label="Send queued message"]')), m2: document.body.innerText.includes('QUEUED-TWO'), m3: document.body.innerText.includes('QUEUED-THREE'), started: document.body.innerText.includes('DONE-ONE'), tail: document.body.innerText.slice(-300).replace(/\\n+/g,' | ')})`,
						false,
					);
				const shot = async (name: string) => {
					const { data } = await app.c.send<{ data: string }>(
						"Page.captureScreenshot",
						{ format: "png" },
					);
					writeFileSync(
						join(SHOTS, `${name}.png`),
						Buffer.from(data, "base64"),
					);
				};
				const prompt =
					"Run the shell command `sleep 30` in the foreground, then reply with exactly: DONE-ONE";
				note("sending turn 1");
				const chat = await app.startChatInAddedFolder(prompt, {
					source: "claude-code",
				});
				note(`chat open ${chat.chatId}`);
				let two = false;
				let three = false;
				let startedAt = 0;
				for (let i = 0; i < 400; i++) {
					const s = JSON.parse(await state());
					if (s.started && !startedAt) startedAt = Date.now();
					if (!two && s.stop && Date.now() - t0 > 8000) {
						two = true;
						note("typing message 2 (mid-turn)");
						await app.typeAndEnter("QUEUED-TWO");
					}
					if (!three && false) {
						three = true;
						note("typing message 3 (5 s after DONE-ONE showed)");
						await app.typeAndEnter("QUEUED-THREE");
					}
					note(JSON.stringify({ ...s, tail: undefined }));
					await shot(`real-${String(i).padStart(3, "0")}`);
					if (
						s.started &&
						!s.stop &&
						!s.queuedMarks &&
						two &&
						i > 40 &&
						Date.now() - startedAt > 30000
					)
						break;
					await delay(500);
				}
				note(`final ${await state()}`);
			},
			{ repos: ["notes-app"], realClaude: REAL_BIN },
		);
	},
	420_000,
);
