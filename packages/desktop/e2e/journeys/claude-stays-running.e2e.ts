import { existsSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_LOG_FILE,
	CLAUDE_SLOW_SERVER_FILE,
	type Desktop,
	journey,
} from "../harness";

const context = inject("e2e");

// 2026-12-29: every message to a Claude Code chat waited 5 s, and 27 s offline,
// while Claude Code connected to the person's tool servers again. It stays
// running between messages, starts while the person types, and what it waits for
// is named. The stand-in CLI connects for CONNECT_MS before it reads anything.
const CONNECT_MS = 4_000;

type Line = {
	pid: number;
	at: number;
	start?: string;
	superAgent?: boolean;
	model?: string;
	read?: string;
	asked?: string;
};
/** What the chat's own Claude Code did: its project's Super agent runs one too. */
const log = (app: Desktop): Line[] => {
	const file = join(app.home, CLAUDE_LOG_FILE);
	const all: Line[] = existsSync(file)
		? readFileSync(file, "utf8")
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line))
		: [];
	const others = new Set(
		all.flatMap((line) => (line.superAgent ? [line.pid] : [])),
	);
	return all.filter((line) => !others.has(line.pid));
};
const starts = (app: Desktop) => log(app).filter((line) => line.start);
/** Why each kept CLI was ended, in order. */
const endings = (app: Desktop) =>
	readFileSync(join(app.dir, "steps"), "utf8")
		.split("\n")
		.flatMap(
			(line) => /"claude:kept-ended","why":"([^"]+)"/.exec(line)?.[1] ?? [],
		);
/** What the threads' own Claude Code asked the model: the Super agent looks at a thread when it likes. */
const requests = (app: Desktop) => log(app).filter((line) => line.asked).length;
const askedAt = (app: Desktop, text: string) =>
	log(app).find((line) => line.asked?.includes(text))?.at ?? 0;
const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};
const living = (app: Desktop) =>
	starts(app).filter(({ pid }) => alive(pid)).length;
const until = async (what: string, check: () => boolean | Promise<boolean>) => {
	const end = Date.now() + 25_000;
	while (!(await check())) {
		if (Date.now() > end) throw new Error(`Never saw: ${what}`);
		await delay(50);
	}
};
const workingLine = (app: Desktop) =>
	app.c.eval<string>(
		`document.querySelector('[data-kind="working"]')?.innerText ?? ""`,
		false,
	);

/** Sends as a person does; the time from Enter to Claude Code's request to the model. */
async function sendTimed(app: Desktop, chatId: string, text: string) {
	await app.typeInComposer(text);
	const sent = Date.now();
	await app.typeEnter();
	await until(`the request of "${text}"`, () => askedAt(app, text) > 0);
	await until(`the reply to "${text}"`, async () =>
		(
			await app.c.eval<string>(
				`[...document.querySelectorAll('[data-role=assistant]')].map((e) => e.innerText).join("\\n")`,
				false,
			)
		).includes(text),
	);
	await app.waitForState(chatId, "idle", 15_000);
	return askedAt(app, text) - sent;
}

const slow = (app: Desktop) =>
	writeFileSync(join(app.home, CLAUDE_SLOW_SERVER_FILE), String(CONNECT_MS));

test("Claude Code stays for the next message, starts while the person types, and says what it connects to", () =>
	journey(
		context,
		"claude-stays-running",
		async (app) => {
			await app.addProjectFromFolder();
			slow(app);
			const starting = app.startChat("First one", { source: "claude-code" });
			await until("what it connects to", async () =>
				/^Connecting to PostHog$/.test(await workingLine(app)),
			);
			await app.shot("connecting");
			const { chatId } = await starting;
			await app.waitForReply(chatId, "First one");
			expect(await workingLine(app)).toBe("");

			// The next messages go to the same process, which is connected.
			const second = await sendTimed(app, chatId, "Second one");
			const third = await sendTimed(app, chatId, "Third one");
			expect(endings(app)).toEqual([]);
			expect(starts(app)).toHaveLength(1);
			expect(Math.max(second, third)).toBeLessThan(CONNECT_MS / 2);

			// A new thread: its own starts while the first message is typed, asks no
			// model, and takes the message.
			const asked = requests(app);
			const another = await app.startChat("In a new thread", {
				source: "claude-code",
				typed: async () => {
					await until("one for the new thread", () => starts(app).length === 2);
					await delay(CONNECT_MS + 500);
					expect(requests(app)).toBe(asked);
				},
			});
			await app.waitForReply(another.chatId, "In a new thread");
			await app.waitForState(another.chatId, "idle", 15_000);
			expect(starts(app)).toHaveLength(2);
			expect(starts(app)[1]?.start).not.toBe("resumed");
			await app.openThread(chatId);
			await sendTimed(app, chatId, "Back in the first");
			const before = starts(app).length;

			// Another model: another process, in the same conversation.
			await app.pickModel(1, "claude-code");
			const changed = await sendTimed(app, chatId, "With another model");
			expect(starts(app)).toHaveLength(before + 1);
			expect(starts(app)[before]?.start).toBe("resumed");
			expect(starts(app)[before]?.model).not.toBe(starts(app)[0]?.model);
			await until(
				"this chat's one and the new thread's",
				() => living(app) === 2,
			);

			// Low memory: none waits. Then typing starts one, and asks no model.
			const memory = join(app.dir, "memory-load");
			writeFileSync(memory, "null");
			await until("none with low memory", () => living(app) === 0);
			await app.typeInComposer("Typing with low memory");
			await until("why none starts", () =>
				readFileSync(join(app.dir, "steps"), "utf8").includes(
					'"claude:not-ahead","why":"low memory"',
				),
			);
			await delay(300);
			expect(starts(app)).toHaveLength(before + 1);
			rmSync(memory);
			await app.reload();
			const askedBefore = requests(app);
			await app.typeInComposer("Typed");
			await until(
				"one that starts",
				() => starts(app).length === before + 2,
			).catch(async (error) => {
				const steps = readFileSync(join(app.dir, "steps"), "utf8");
				throw new Error(
					`${error.message} (composer: ${await app.composerModel()}, "${await app.composerText()}"; ${steps.trim().split("\n").slice(-4).join(" ")})`,
				);
			});
			await delay(CONNECT_MS + 500);
			expect(requests(app)).toBe(askedBefore);
			const typed = await sendTimed(app, chatId, "Typed first");
			expect(starts(app)).toHaveLength(before + 2);
			expect(typed).toBeLessThan(CONNECT_MS / 2);
			console.log(
				JSON.stringify({
					connectMs: CONNECT_MS,
					second,
					third,
					changed,
					typed,
				}),
			);

			// Stop, then the next message.
			const release = app.model.hold("Held one");
			await app.send("Held one");
			await until("its request", () => askedAt(app, "Held one") > 0);
			await app.c.eval(
				`document.querySelector('button.session-send[aria-label="Stop"]').click()`,
				false,
			);
			await app.waitForState(chatId, "idle", 30_000);
			release();
			await until("none after Stop", () => living(app) === 0);
			await sendTimed(app, chatId, "After the stop");
			expect(living(app)).toBe(1);

			// The app is quit, and forced to quit: nothing is left running.
			await app.restart();
			await until("none after quitting", () => living(app) === 0);
			await app.openThread(chatId);
			await sendTimed(app, chatId, "After the restart");
			expect(living(app)).toBe(1);
			await app.forceQuit(() =>
				until("none after a force-quit", () => living(app) === 0),
			);
			await app.openThread(chatId);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts).toEqual([]);
			expect(pageErrors).toEqual([]);
		},
		{
			repos: ["shop-app"],
			claudeCode: true,
			env: (dir) => ({ YTIMESY_DEBUG_BROWSER: join(dir, "steps") }),
		},
	));
