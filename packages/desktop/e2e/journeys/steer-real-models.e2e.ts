import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { inject, test } from "vitest";
import { type Desktop, journey, pairBaseProfile } from "../harness";

const context = inject("e2e");

// Steering with real models on the person's own plan logins, in a profile and a
// folder of its own: E2E_REAL_STEER=claude-code,codex (E2E_REAL_CLAUDE=<cli
// path> for the first). Each moment prints one STEER line, hit or miss, and
// nothing is tried twice; the run fails at the end if any moment missed.
const routes = (process.env.E2E_REAL_STEER ?? "").split(",").filter(Boolean);
const CLAUDE = process.env.E2E_REAL_CLAUDE || "/opt/homebrew/bin/claude";
const SEND = `document.querySelector('button[aria-label="Send queued message"]')`;
const STORY =
	"Without using any tool, write a story of about 2500 words about a lighthouse keeper. Its last line must be THE-END.";

/**
 * Loaded into the app before its own code: it can never renew the person's
 * ChatGPT login (a renewal retires the Codex CLI's copy and signs them out).
 */
const noRenewal = (dir: string) => {
	const file = join(dir, "no-renewal.cjs");
	writeFileSync(
		file,
		`const tls = require("node:tls");
const note = (line) => require("node:fs").appendFileSync(${JSON.stringify(join(dir, "no-renewal.log"))}, line + "\\n");
const connect = tls.connect;
tls.connect = function (...args) {
	if (args.some((a) => a && typeof a === "object" && [a.host, a.hostname, a.servername].includes("auth.openai.com"))) {
		note("blocked");
		throw new Error("This run never renews the login.");
	}
	return connect.apply(this, args);
};
note("loaded " + (process.type || "node"));
`,
	);
	return `--require=${JSON.stringify(file)}`;
};

const text = (app: Desktop, role: string) =>
	app.c.eval<string>(
		`[...document.querySelectorAll('[data-role=${role}]')].map((e) => e.innerText).join('\\n')`,
		false,
	);
const stateOf = async (app: Desktop, chatId: string) =>
	(await app.chats()).find((chat) => chat.id === chatId)?.state;

async function until(
	what: string,
	seen: () => Promise<boolean> | boolean,
	ms: number,
) {
	const end = Date.now() + ms;
	while (!(await seen())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(100);
	}
}

for (const source of ["claude-code", "codex"] as const) {
	const claude = source === "claude-code";
	test.skipIf(!routes.includes(source))(
		`real ${source}: a message sent now, a Super agent's steer and its interrupt are read by the working thread`,
		async () => {
			const profile = join(context.root, `profile-real-steer-${source}`);
			await pairBaseProfile(context, profile, context.cookie2);
			await journey(
				{ ...context, baseProfile: profile },
				`steer-real-${source}`,
				async (app) => {
					if (!claude) {
						const guard = readFileSync(join(app.dir, "no-renewal.log"), "utf8");
						if (!guard.includes("loaded"))
							throw new Error("The renewal guard is not in the app.");
					}
					const cheap = claude ? "Haiku" : "Luna";
					const project = await app.addProjectFromFolder();
					const { chatId, model } = await app.startChat(
						"Reply with exactly: READY",
						{ source },
					);
					await until(
						"READY",
						async () => (await text(app, "assistant")).includes("READY"),
						120_000,
					);
					await app.waitForState(chatId, "idle", 60_000);
					const picked = await app.pickModel(cheap, source).catch(() => model);
					console.info(`STEER ${source} | model ${picked}`);
					const misses: string[] = [];

					/** One moment: starts the work, steers, and says what happened. */
					const only = process.env.E2E_REAL_STEER_MOMENTS;
					const moment = async (input: {
						name: string;
						word: string;
						ask: string;
						/** The work has begun. */
						begun: () => Promise<boolean> | boolean;
						/** Steers; answers when the thread was sent the message. */
						steer: () => Promise<number>;
						/** The work's own end was reached after all. */
						finished: () => Promise<boolean> | boolean;
						newTurn?: boolean;
					}) => {
						if (only && !input.name.includes(only)) return;
						let line = "";
						try {
							await app.send(input.ask);
							await until("the thread working", input.begun, 90_000);
							if (!input.name.includes("writing")) await delay(2_000);
							const sentAt = await input.steer();
							// A new turn: the thread stopped and ran again before it answered
							// (stopping alone is this turn's own end, seen before its words).
							let left = false;
							let again = false;
							await until(
								input.word,
								async () => {
									const runs = (await stateOf(app, chatId)) === "running";
									again ||= left && runs;
									left ||= !runs;
									return (await text(app, "assistant")).includes(input.word);
								},
								120_000,
							);
							const seconds = (Date.now() - sentAt) / 1000;
							const waited = again;
							await app.shot(`steer-${source}-${input.name}`);
							let stops = true;
							await app.waitForState(chatId, "idle", 30_000).catch(() => {
								stops = false;
							});
							const finished = await input.finished();
							line = `answered ${input.word} ${seconds.toFixed(1)} s after the send | ${input.newTurn ? "new turn (interrupt)" : waited ? "NOT the same turn" : "same turn"} | ${stops ? "then stopped" : "did NOT stop"} | the old work was ${finished ? "finished: MISS" : "dropped"}`;
							if (finished || !stops || (waited && !input.newTurn))
								misses.push(input.name);
						} catch (error) {
							line = `MISS: ${error instanceof Error ? error.message : error}`;
							misses.push(input.name);
							await app.shot(`steer-${source}-${input.name}-missed`);
							await app.openThread(chatId).catch(() => {});
							await app.c.eval(
								`document.querySelector('button.session-send[aria-label="Stop"]')?.click()`,
								false,
							);
							await app.waitForState(chatId, "idle", 30_000).catch(() => {});
						}
						console.info(`STEER ${source} | ${input.name} | ${line}`);
					};
					const sendNow = async (message: string) => {
						await app.send(message);
						await until(
							"Send now",
							() => app.c.eval<boolean>(`Boolean(${SEND})`, false),
							15_000,
						);
						const at = Date.now();
						await app.c.eval(`${SEND}.click()`, false);
						return at;
					};
					/** Asks the Super agent; the time is when its message shows in the thread. */
					const bySuperAgent = async (mode: string, message: string) => {
						await app.openSuperAgent(project.id);
						await app.pickModel(cheap, source).catch(() => "");
						const askedAt = Date.now();
						await app.send(
							`Call message_thread once with id ${chatId}, mode "${mode}" and exactly this text: ${message}`,
						);
						await app.openThread(chatId);
						await until(
							"the Super agent's message in the thread",
							async () =>
								app.c.eval<boolean>(
									`document.querySelector('.session-timeline')?.innerText.includes(${JSON.stringify(message)}) === true`,
									false,
								),
							120_000,
						);
						const at = Date.now();
						console.info(
							`STEER ${source} | the Super agent took ${((at - askedAt) / 1000).toFixed(1)} s to send it (${mode})`,
						);
						return at;
					};
					// Claude Code's words may show only once the answer is complete: the
					// message goes in a fixed time after the start (its CLI needs 4 to 7 s).
					const story = () => {
						let asked = 0;
						return {
							ask: STORY,
							begun: () => {
								asked ||= Date.now();
								return Date.now() - asked > (claude ? 8_000 : 5_000);
							},
							finished: async () =>
								(await text(app, "assistant")).includes("THE-END"),
						};
					};
					const command = (name: string) => {
						const started = join(app.dir, `${name}-started`);
						// The second step needs what the first one prints at its end, so
						// the model cannot start both at once.
						const after = `${name}-after-`;
						return {
							ask: `Do these two steps as two separate shell tool calls, in the foreground. 1: touch '${started}'; sleep 20; echo $RANDOM 2: touch '${join(app.dir, after)}N', with N the number step 1 printed. Then reply with THE-END.`,
							begun: () => existsSync(started),
							finished: () =>
								readdirSync(app.dir).some((file) => file.startsWith(after)),
						};
					};
					await moment({
						name: "send-now-while-writing",
						word: "PELICAN-ONE",
						...story(),
						steer: () => sendNow("stop and say PELICAN-ONE"),
					});
					await moment({
						name: "super-agent-steer-while-writing",
						word: "PELICAN-TWO",
						...story(),
						steer: () => bySuperAgent("steer", "stop and say PELICAN-TWO"),
					});
					await moment({
						name: "send-now-during-a-20-s-command",
						word: "PELICAN-THREE",
						...command("three"),
						steer: () => sendNow("stop and say PELICAN-THREE"),
					});
					await moment({
						name: "super-agent-interrupt-during-a-20-s-command",
						word: "PELICAN-FOUR",
						...command("four"),
						steer: () => bySuperAgent("interrupt", "stop and say PELICAN-FOUR"),
						newTurn: true,
					});
					if (!claude)
						console.info(
							`STEER codex | renewals blocked: ${readFileSync(join(app.dir, "no-renewal.log"), "utf8").split("blocked").length - 1}`,
						);
					if (misses.length)
						throw new Error(`Missed on ${source}: ${misses.join(", ")}`);
				},
				{
					repos: ["shop-app"],
					...(claude
						? { realClaude: CLAUDE }
						: {
								realCodex: true,
								env: (dir: string) => ({ NODE_OPTIONS: noRenewal(dir) }),
							}),
				},
			);
		},
		900_000,
	);
}
