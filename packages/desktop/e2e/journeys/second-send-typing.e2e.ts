import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// The person types the second message while the new chat opens (the first
// Enter was pressed a moment ago): every character stays in the composer, in
// order, with focus kept, and after Enter the message is in the transcript.
// The composer is tagged once; a lost tag means the element was remounted.
const COMPOSER = `document.querySelector('textarea')`;
const SHOTS = process.env.E2E_SHOTS ?? "";
const TEXT = "typed while it opens";

for (const held of [true, false])
	for (const throttle of [1, 4])
		for (const start of [0, 50, 150, 300]) {
			const name = `${held ? "held" : "local"}-x${throttle}-${start}`;
			test(`typing a second message from ${start} ms after the first Enter (${held ? "server-held" : "local-only"}, CPU x${throttle}) loses no character and no focus`, async () => {
				const profile = join(context.root, `profile-typing-${name}`);
				if (held) await pairBaseProfile(context, profile, context.cookie2);
				await journey(
					held ? { ...context, baseProfile: profile } : context,
					`second-send-typing-${name}`,
					async (app) => {
						const first = `first message ${name}`;
						const release = app.model.hold(first);
						app.model.sent.add(TEXT);
						await app.startChatInAddedFolder(first, {
							source: held ? "claude-code" : undefined,
							raw: true,
						} as never);
						const t0 = Date.now();
						if (process.env.E2E_PROBE)
							for (let i = 0; i < 12; i++) {
								console.log(
									`[probe] ${Date.now() - t0} ${await app.c.eval<string>(`JSON.stringify((() => { const c = ${COMPOSER}; const a = document.activeElement; return { has: Boolean(c), disabled: c?.disabled, ro: c?.readOnly, ph: c?.placeholder, active: a?.tagName + '.' + (a?.className || '').toString().slice(0, 30), path: location.pathname.slice(0,12), n: document.querySelectorAll('textarea').length }; })())`, false)}`,
								);
								await delay(100);
							}
						if (throttle > 1)
							await app.c.send("Emulation.setCPUThrottlingRate", {
								rate: throttle,
							});
						await app.c.eval(
							`(() => { const c = ${COMPOSER}; if (c) { c.dataset.tag = 'tagged'; c.focus(); } })()`,
							false,
						);
						await delay(start);
						const lines: string[] = [];
						const remounted = false;
						const focusLost = false;
						const broken = "";
						let sofar = "";
						for (const ch of TEXT) {
							await app.c.send("Input.dispatchKeyEvent", {
								type: "char",
								text: ch,
								key: ch,
							});
							sofar += ch;
							const snap = JSON.parse(
								await app.c.eval<string>(
									`JSON.stringify((() => { const c = ${COMPOSER}; return { tag: c?.dataset.tag ?? null, value: c?.value ?? null, dis: c?.disabled, act: (() => { const a = document.activeElement; return `${a?.tagName}[${a?.getAttribute('aria-label') ?? ''}|${String(a?.className ?? '').slice(0, 40)}|${(a?.textContent ?? '').slice(0, 20)}|${a?.closest('[data-kind],[role=dialog],[role=menu],form')?.getAttribute('data-kind') ?? a?.parentElement?.className?.toString().slice(0, 30)}]`; })(), focus: Boolean(c) && document.activeElement === c, path: location.pathname.slice(0, 16) }; })())`,
									false,
								),
							) as 
								tag: string | null;
								value: string | null;
								dis?: boolean;
								act?: string;
								focus: boolean;
								path: string;;
							if (snap.tag !== "tagged") remounted = true;
							if (!snap.focus) focusLost = true;
							if (snap.value !== sofar && !broken)
								broken = `after ${JSON.stringify(sofar)} the box holds ${JSON.stringify(snap.value)}`;
							lines.push(
								`${Date.now() - t0} ms key ${JSON.stringify(ch)} tag=${snap.tag} focus=${snap.focus} disabled=${snap.dis} active=${snap.act} value=${JSON.stringify(snap.value)} path=${snap.path}`,
							);
							await delay(50);
						}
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
						let inTranscript = false;
						let inBox = false;
						for (let i = 0; i < 80 && !inTranscript; i++) {
							await delay(100);
							inTranscript = await app.c.eval<boolean>(
								`document.body.innerText.includes(${JSON.stringify(TEXT)}) && !${COMPOSER}?.value.includes(${JSON.stringify(TEXT)})`,
								false,
							);
						}
						inBox = (
							await app.c.eval<string>(`${COMPOSER}?.value ?? ''`, false)
						).includes(TEXT);
						if (throttle > 1)
							await app.c.send("Emulation.setCPUThrottlingRate", { rate: 1 });
						const head = `remounted=${remounted} focusLost=${focusLost} broken=${broken || "no"} inTranscript=${inTranscript} inBox=${inBox}`;
						lines.unshift(head);
						if (SHOTS)
							writeFileSync(
								join(SHOTS, `typing-${name}.txt`),
								lines.join("\n"),
							);
						console.log(`[e2e] ${name} ${head}`);
						if (broken || focusLost) console.log(lines.join("\n"));
						release();
						expect(broken, `${name}: every character stays, in order`).toBe("");
						expect(focusLost, `${name}: focus kept`).toBe(false);
						expect(
							inTranscript || inBox,
							`${name}: in the transcript or still in the box`,
						).toBe(true);
					},
					{
						repos: ["notes-app"],
						claudeCode: held,
						...(held ? env: () => ({ YTIMESY_LOCAL_ONLY: "nobody" }) : ),
					},
				);
			}, 150_000);
		}
