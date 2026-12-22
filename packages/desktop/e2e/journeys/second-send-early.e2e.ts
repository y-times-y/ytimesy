import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// A message typed right after the first send of a new chat (before the chat
// opens, before Stop shows) always ends in one of two places: in the
// transcript (sent or waiting) or still in the composer. Never nowhere.
const COMPOSER = `document.querySelector('textarea')`;
const SHOTS = process.env.E2E_SHOTS ?? "";

for (const source of ["anthropic", "claude-code"] as const)
	for (const wait of [300, 800, 1600, 3000]) {
		const held = source === "claude-code";
		test(`a second message typed ${wait} ms after the first send of a new chat (${source}${held ? ", server-held" : ""}) is in the transcript or still in the composer`, async () => {
			const profile = join(context.root, `profile-early-${source}-${wait}`);
			if (held) await pairBaseProfile(context, profile, context.cookie2);
			await journey(
				held ? { ...context, baseProfile: profile } : context,
				`second-send-early-${source}-${wait}`,
				async (app) => {
					const first = `first message ${wait}`;
					const second = `SECOND-${wait}`;
					const release = app.model.hold(first);
					app.model.sent.add(second);
					const t0 = { at: 0 };
					await app.startChatInAddedFolder(first, { source, noWait: true });
					t0.at = Date.now();
					await delay(wait);
					const lines: string[] = [];
					const note = (m: string) =>
						lines.push(`${Date.now() - t0.at} ms ${m}`);
					const val = () =>
						app.c.eval<string>(`${COMPOSER}?.value ?? '<no composer>'`, false);
					await app.c.eval(
						`${COMPOSER}?.focus(); ${COMPOSER}?.select()`,
						false,
					);
					await app.c.send("Input.insertText", { text: second });
					await delay(150);
					note(
						`before Enter: composer=${JSON.stringify(await val())} path=${await app.path()}`,
					);
					await app.c.send("Input.dispatchKeyEvent", {
						type: "rawKeyDown",
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
					});
					await app.c.send("Input.dispatchKeyEvent", {
						type: "keyUp",
						key: "Enter",
						code: "Enter",
						windowsVirtualKeyCode: 13,
					});
					let seen = false;
					let boxHas = false;
					for (let i = 0; i < 100; i++) {
						seen = await app.c.eval<boolean>(
							`document.body.innerText.includes(${JSON.stringify(second)}) && ![...document.querySelectorAll('textarea')].some(t => t.value.includes(${JSON.stringify(second)}))`,
							false,
						);
						boxHas = (await val()).includes(second);
						if (i % 5 === 0)
							note(
								`transcript=${seen} composer=${boxHas} path=${await app.path()}`,
							);
						if (seen && i > 20) break;
						await delay(100);
					}
					note(`end: ${JSON.stringify(app.consoleLines)}`);
					if (SHOTS)
						writeFileSync(
							join(SHOTS, `early-${source}-${wait}.txt`),
							lines.join("\n"),
						);
					console.log(`[e2e] ${source} ${wait}\n${lines.join("\n")}`);
					release();
					expect(
						seen || boxHas,
						`${source} ${wait} ms: the message is in the transcript or still in the composer`,
					).toBe(true);
				},
				{
					repos: ["notes-app"],
					claudeCode: held,
					...(held ? { env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }) } : {}),
				},
			);
		}, 150_000);
	}
