import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { type Desktop, journey } from "../harness";

const context = inject("e2e");

// The owner's report (desktop beta.9): in a project's Super agent chat on this
// computer, a message sent after an earlier one did not show: the chat said it
// was working, and the message appeared seconds later. Every message sent there
// shows within 200 ms of Enter and stays on screen, whatever came before it: a
// quiet wake from a thread, an answer that used a tool, or a wake still running.

const SHOWN_MS = 200;
const WATCH_MS = 6_000;

/** Sends `text` and returns what is wrong with how it showed ("" when it showed at once and stayed). */
async function sendAndWatch(app: Desktop, text: string, where: string) {
	await app.timedSend(text);
	await delay(WATCH_MS);
	const timing = await app.sendTiming();
	const seen = JSON.stringify(timing);
	console.log(`[e2e] ${where}: ${seen}`);
	if (!timing || timing.bubbleMs === null)
		return `${where}: the message never showed (${seen})`;
	// A shared runner that stalled gets that much more; the page's own work
	// does not (send-shows-at-once.e2e.ts).
	const slack = Math.max(timing.idleLateMs, timing.stallMs);
	if (timing.bubbleMs > SHOWN_MS + slack)
		return `${where}: shown after ${timing.bubbleMs} ms (${seen})`;
	const gone = timing.inPage.find((entry) => !entry.on);
	if (gone) return `${where}: gone at ${gone.ms} ms (${seen})`;
	return "";
}

test("a message sent in a Super agent chat on this computer shows at once and stays, after a quiet wake, after an answer with a tool, and during a wake", () =>
	journey(
		context,
		"super-agent-send-stays",
		async (app) => {
			const project = await app.addProjectFromFolder();
			const thread = await app.startChat("Write the release notes", {
				folder: "shop-app",
				source: "claude-code",
			});
			await app.waitForReply(thread.chatId, "Write the release notes");
			await app.openSuperAgent(project.id);
			const y2 = (await app.path()).split("/thread/")[1] ?? "";
			await app.waitForState(y2, "idle", 60_000);
			await delay(2000);
			const wrong: string[] = [];
			const check = async (text: string, where: string) => {
				// The model answers late, as a real one: the message must hold its place meanwhile.
				const release = app.model.hold(text);
				try {
					const problem = await sendAndWatch(app, text, where);
					if (problem) wrong.push(problem);
				} finally {
					release();
				}
				await app.waitForReply(y2, text, 60_000);
				await app.waitForState(y2, "idle", 60_000);
				await delay(1500);
			};

			await check("Keep it simple please", "after a quiet wake");
			await check("Show me a screenshot", "right after an answer");

			// An answer that used a tool, its result long.
			const listing = "List what the threads are doing";
			app.model.script = (request) =>
				request.lastUser.includes(listing) && request.toolsSince === 0
					? { tool: { name: "threads", input: {} } }
					: undefined;
			await check(listing, "a request that uses a tool");
			await check("Thanks, go on", "after an answer that used a tool");

			// A wake whose turn is still running when the person sends.
			let finishWake: () => void = () => undefined;
			const held = new Promise<void>((done) => {
				finishWake = done;
			});
			app.model.wakeScript = () => ({
				text: "NOTHING_TO_REPORT",
				until: held,
			});
			await app.openThread(thread.chatId);
			await app.send("Shorten the notes");
			await app.openSuperAgent(project.id);
			await app.waitForState(y2, "running", 30_000);
			const during = "Is it done yet?";
			const problem = await sendAndWatch(app, during, "while a wake runs");
			if (problem) wrong.push(problem);
			finishWake();
			await app.waitForReply(y2, during, 60_000);

			const { toasts, pageErrors } = await app.problems();
			expect([...wrong, ...toasts, ...pageErrors]).toEqual([]);
		},
		{ repos: ["shop-app"], claudeCode: true },
	));
