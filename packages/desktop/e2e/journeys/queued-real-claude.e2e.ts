import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import pg from "pg";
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
				const db = new pg.Client({ connectionString: context.databaseUrl });
				await db.connect();
				const inbox = async () =>
					JSON.stringify(
						(
							await db.query(
								"select left(id::text,8) id, accepted, queued_send is not null as q, left(coalesce(recipient_id::text,''),8) r from agent_peer_inbox order by created_at",
							)
						).rows,
					);
				let lastInbox = "";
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
				await app.c.eval(
					`window.__f=[];const of=window.fetch;window.fetch=async(...a)=>{const r=await of(...a);const u=String(a[0]?.url||a[0]).slice(0,90);r.clone().text().then(t=>{if(t.includes('QUEUED-TWO')||/mode/.test(t))window.__f.push(Math.round(performance.now())+' '+u+' q2='+t.includes('QUEUED-TWO')+' len='+t.length+' '+(t.match(/"mode":"[a-z]+"/)||[''])[0]+' turn='+(t.match(/"turnStatus":"[a-z]+"/)||[''])[0])}).catch(()=>{});return r}`,
					false,
				);
				let settled = 0;
				let two = false;
				let endedAt = 0;
				for (let i = 0; i < 2000; i++) {
					const s = JSON.parse(await state());
					if (
						!two &&
						(process.env.E2E_EARLY
							? Date.now() - t0 > Number(process.env.E2E_EARLY)
							: s.stop && Date.now() - t0 > 8000)
					) {
						two = true;
						note("typing message 2 (mid-turn)");
						await app.typeAndEnter("QUEUED-TWO");
					}
					note(JSON.stringify({ ...s, tail: undefined }));
					const ib = await inbox().catch((e) => String(e).slice(0, 80));
					if (ib !== lastInbox) {
						lastInbox = ib;
						note(`inbox ${ib}`);
					}
					if (i % 6 === 0) await shot(`real-${String(i).padStart(4, "0")}`);
					// The first turn took 30+ s: it has ended once Stop left after message 2 was typed.
					if (two && !s.stop && Date.now() - t0 > 20_000 && !endedAt) {
						endedAt = Date.now();
						note("turn ended (Stop gone)");
					}
					// Done: message 2 answered (shown, not waiting, nothing running) for 10 s, or 120 s after the end.
					if (endedAt && Date.now() - endedAt > 120_000) break;
					if (endedAt && s.m2 && !s.queuedMarks && !s.stop) {
						settled = settled || Date.now();
						if (Date.now() - settled > 10_000) break;
					} else settled = 0;
					await delay(100);
				}
				note(`final ${await state()}`);
				note(
					`fetches ${await app.c.eval<string>("JSON.stringify(window.__f)", false)}`,
				);
				note(
					`page log ${JSON.stringify(app.consoleLines.slice(0, 60), null, 0)}`,
				);
			},
			{
				repos: ["notes-app"],
				realClaude: REAL_BIN,
				env: () =>
					process.env.E2E_LOCAL_ONLY ? {} : { YTIMESY_LOCAL_ONLY: "nobody" },
			},
		);
	},
	420_000,
);
