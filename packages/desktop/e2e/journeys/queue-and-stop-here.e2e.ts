import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { CLAUDE_SLOW_START, type Desktop, journey } from "../harness";

const context = inject("e2e");

// A person's report (desktop beta.6, local-only mode): in a chat on This
// computer, a message typed while the agent ran said "This chat could not be
// continued on this computer. Nothing was sent." instead of waiting its turn,
// and a chat showed Working after its agent had stopped. Their chats include
// Claude Code sessions imported in bulk into a folder that is one of their
// projects, and they run Claude Code through its own CLI as well as a key.

const STOP = `document.querySelector('button.session-send[aria-label="Stop"]')`;

/** The open chat shows its turn as running (the composer's Stop), or its sidebar row is under Working. */
async function showsWorking(app: Desktop, chatId: string) {
	const stop = await app.c.eval<boolean>(
		`Boolean(${STOP}?.getClientRects().length)`,
		false,
	);
	const group = await app.groupOf(chatId);
	return { stop, row: group === "working" };
}

/** A message sent while a turn runs waits, with no error, and runs after the turn. */
async function queueWhileRunning(app: Desktop, chatId: string, tag: string) {
	const first = `${tag}: a long turn`;
	const queued = `${tag}: sent while it runs`;
	const release = app.model.hold(first);
	await app.send(first);
	await app.waitForState(chatId, "running", 30_000);
	await app.send(queued);
	await delay(2500);
	const { toasts } = await app.problems();
	expect(toasts, `${tag}: error toasts after queuing`).toEqual([]);
	expect(
		app.model.requestsFor(queued).length,
		`${tag}: the queued message ran before the turn ended`,
	).toBe(0);
	release();
	await app.waitForReply(chatId, first, 45_000);
	await app.waitForReply(chatId, queued, 45_000);
	expect(
		(await app.problems()).toasts,
		`${tag}: error toasts after the queue ran`,
	).toEqual([]);
}

/** Stop ends the turn: the composer and the row leave Working within seconds, and stay out of it after a reload. */
async function stopTurn(app: Desktop, chatId: string, tag: string) {
	const text = `${tag}: a turn to stop`;
	const release = app.model.hold(text);
	try {
		await app.send(text);
		await app.waitForState(chatId, "running", 30_000);
		await app.openSidebar();
		await app.c.eval(`${STOP}?.click()`, false);
		const stopped = Date.now();
		let last = await showsWorking(app, chatId);
		while (Date.now() - stopped < 8_000) {
			last = await showsWorking(app, chatId);
			if (!last.stop && !last.row) break;
			await delay(300);
		}
		expect(last, `${tag}: Working 8 s after Stop`).toEqual({
			stop: false,
			row: false,
		});
		await app.waitForState(chatId, "idle", 15_000).catch(async () => {
			const state = (await app.chats()).find((c) => c.id === chatId)?.state;
			if (state !== "failed")
				throw new Error(`${tag}: the store says ${state} after Stop`);
		});
		// Out of Working for good: a few seconds, then after a reload.
		for (let sample = 0; sample < 6; sample++) {
			expect(
				await showsWorking(app, chatId),
				`${tag}: Working again ${sample}s after Stop`,
			).toEqual({ stop: false, row: false });
			await delay(1000);
		}
		await app.reload();
		if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
		for (let sample = 0; sample < 6; sample++) {
			expect(
				await showsWorking(app, chatId),
				`${tag}: Working after a reload (${sample}s)`,
			).toEqual({ stop: false, row: false });
			await delay(1000);
		}
		expect((await app.problems()).toasts, `${tag}: error toasts`).toEqual([]);
	} finally {
		release();
	}
}

for (const source of ["anthropic", "claude-code"] as const) {
	const route = source === "anthropic" ? "a key" : "Claude Code";

	test(`an imported session on this computer (${route}): a message sent while it runs waits and runs next, and Stop leaves Working`, () =>
		journey(
			context,
			`queue-stop-imported-${source}`,
			async (app) => {
				// The owner's shape: the session's folder is one of their projects on
				// this computer (local-only mode), then the bulk import.
				await app.addProjectFromFolder();
				await app.importSessions(1);
				const imported = (await app.chats()).find((chat) =>
					chat.title?.includes("Wire the settings page"),
				);
				expect(imported, "the imported chat").toBeTruthy();
				const chatId = imported?.id as string;
				await app.openThread(chatId);
				await app.pickModel(0, source);
				await app.send("Keep going");
				await app.waitForReply(chatId, "Keep going");

				await queueWhileRunning(app, chatId, `imported ${source}`);
				await stopTurn(app, chatId, `imported ${source}`);
				expect((await app.problems()).pageErrors).toEqual([]);
			},
			{
				repos: ["settings-app"],
				claudeCode: source === "claude-code",
				sessions: [
					{
						id: `queue-stop-imported-${source}`,
						repo: "settings-app",
						firstMessage: "Wire the settings page",
					},
				],
			},
		));

	test(`a chat started on this computer (${route}): a message sent while it runs waits and runs next, and Stop leaves Working`, () =>
		journey(
			context,
			`queue-stop-fresh-${source}`,
			async (app) => {
				await app.addProjectFromFolder();
				const { chatId } = await app.startChat("What is in this folder?", {
					source,
				});
				await app.waitForReply(chatId, "What is in this folder?");

				await queueWhileRunning(app, chatId, `fresh ${source}`);
				await stopTurn(app, chatId, `fresh ${source}`);
				expect((await app.problems()).pageErrors).toEqual([]);
			},
			{ repos: ["notes-app"], claudeCode: source === "claude-code" },
		));
}

// Seen on slower computers (CI): a message sent the moment the last turn ended
// was shown as waiting behind it (the page still had that turn running), and
// a Stop while its turn was still starting left the chat Working for good,
// though the turn had stopped. The fake CLI waits before it asks the model, so
// the Stop always lands while the turn starts.
test("a chat on this computer (Claude Code): a message sent right after a turn ends and stopped while its turn starts leaves Working", () =>
	journey(
		context,
		"queue-stop-while-starting",
		async (app) => {
			await app.addProjectFromFolder();
			const { chatId } = await app.startChat("What is in this folder?", {
				source: "claude-code",
			});
			await app.waitForReply(chatId, "What is in this folder?");
			const text = `A turn stopped as it starts ${CLAUDE_SLOW_START}`;
			await app.send(text);
			await app.waitForState(chatId, "running", 30_000);
			await app.openSidebar();
			await app.c.eval(`${STOP}?.click()`, false);
			const stopped = Date.now();
			let last = await showsWorking(app, chatId);
			while (Date.now() - stopped < 8_000) {
				last = await showsWorking(app, chatId);
				if (!last.stop && !last.row) break;
				await delay(300);
			}
			expect(last, "Working 8 s after Stop").toEqual({
				stop: false,
				row: false,
			});
			for (let sample = 0; sample < 6; sample++) {
				expect(
					await showsWorking(app, chatId),
					`Working again ${sample}s after Stop`,
				).toEqual({ stop: false, row: false });
				await delay(1000);
			}
			// The Stop reached the turn before it asked the model.
			expect(app.model.requestsFor("A turn stopped as it starts")).toEqual([]);
			expect((await app.chats()).find((c) => c.id === chatId)?.state).toBe(
				"idle",
			);
			const { toasts, pageErrors } = await app.problems();
			expect(toasts, "error toasts").toEqual([]);
			expect(pageErrors, "page errors").toEqual([]);
		},
		{ repos: ["notes-app"], claudeCode: true },
	));
