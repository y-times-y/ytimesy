import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import { waitUntil } from "../mods";

const context = inject("e2e");
let crashFile = "";

// The reported failure: after the app's local runner died, chats stayed
// "working", Stop did nothing and nothing answered until the app was reopened.
test("the local runner dies mid-turn: the chat stops working by itself and the next message is answered", () =>
	journey(
		context,
		"runner-crash-recovers",
		async (app) => {
			await app.addProjectFromFolder();
			const release = app.model.hold("Write the release notes");
			const thread = await app.startChat("Write the release notes", {
				folder: "shop-app",
			});
			await app.waitForState(thread.chatId, "running", 30_000);
			// The app's store runs the turn before the page has taken the new chat
			// (its first send is still being answered). A runner that dies in that
			// moment is a different failure from this journey's (measured on CI,
			// 12 of 46 runs: the transcript said Working, not Reconnecting; a
			// started message was reported as unsent; the page kept "Sending…"):
			// wait for the page to hold the chat, then crash it mid-turn.
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`Boolean(document.querySelector('[data-open-chat="${thread.chatId}"]'))`,
						false,
					),
				"the page to hold the new chat before the runner dies",
				15_000,
			);
			writeFileSync(crashFile, "");
			const end = Date.now() + 10_000;
			while (existsSync(crashFile) && Date.now() < end) await delay(100);
			// While the runner is down the chat says so instead of Working (the
			// restart is held for a few seconds in this run), and never pulses.
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`document.body.innerText.includes('Reconnecting') && !document.querySelector('.session-working.session-shimmer')`,
						false,
					),
				"the page to say Reconnecting while the runner is down",
				8_000,
			);
			await app.waitForState(thread.chatId, "idle", 30_000);
			// Its Super agent is told, without the person asking.
			const told = () =>
				app.model.requests.some((r) =>
					r.lastUser.includes('"Write the release notes" failed'),
				);
			const by = Date.now() + 30_000;
			while (!told() && Date.now() < by) await delay(300);
			expect(told(), "the Super agent was told").toBe(true);
			// The page follows the server's record, which the restarted runner settles
			// with a round trip: wait until the page itself stops showing it working.
			await waitUntil(
				() =>
					app.c.eval<boolean>(
						`!document.body.innerText.includes('Working on it')`,
						false,
					),
				"the page to stop showing the chat as working",
				60_000,
			);
			release();
			await app.send("Are you there");
			// The interrupted message goes to the model with this one, so the
			// reply is looked for by its place, not its words.
			const answered = async () => {
				const history = await app.history();
				const at = history.findIndex((m) => m.text === "Are you there");
				return (
					at >= 0 && history.slice(at + 1).some((m) => m.role === "assistant")
				);
			};
			const until = Date.now() + 60_000;
			while (!(await answered()) && Date.now() < until) await delay(500);
			expect(await answered(), JSON.stringify(await app.history())).toBe(true);
			await app.waitForState(thread.chatId, "idle", 30_000);
		},
		{
			repos: ["shop-app"],
			env: (dir) => {
				crashFile = join(dir, "crash-runner");
				return {
					YTIMESY_DEV_CRASH_RUNNER_FILE: crashFile,
					YTIMESY_DEV_RUNNER_RESTART_DELAY_MS: "6000",
				};
			},
		},
	));
