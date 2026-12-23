import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import {
	CLAUDE_DEV_SERVER,
	CLAUDE_DEV_SERVER_PID_FILE,
	type Desktop,
	journey,
} from "../harness";
import {
	answerMove,
	clickPlace,
	eventually,
	moveQuestionEnv,
	moveQuestions,
	movingModel,
	PLAN_SHOWN,
	readyToMove,
	serverOf,
	YES,
} from "../move";

const context = inject("e2e");

// Found 2026-12-22 on beta.10: a chat moved while its dev server ran on the
// Mac. The cloud chat showed the command as running for good: nothing
// there could ever see it end. The plan also said "2 messages" where the
// move then sent 6 items.

type Card = {
	readonly background?: { readonly label: string; readonly exitCode?: unknown };
};
const text = (app: Desktop) =>
	app.c.eval<string>("document.body.innerText", false);

test("a command still running on this Mac is not shown as running in the cloud chat", () =>
	journey(
		context,
		"move-with-running-command",
		async (app) => {
			const server = await serverOf(context);
			try {
				await readyToMove(app, server, "move-app");
				app.model.script = movingModel;
				const first = "Say hello to the team";
				const { chatId } = await app.startChatInAddedFolder(first, {
					source: "claude-code",
				});
				await app.waitForReply(chatId, first);
				await app.send(`Start the dev server ${CLAUDE_DEV_SERVER}`);
				const file = join(app.home, CLAUDE_DEV_SERVER_PID_FILE);
				await eventually(() => existsSync(file), "the dev server started");
				await app.waitForState(chatId, "idle", 30_000);
				await eventually(
					async () => (await text(app)).includes("while commands run"),
					"the command shown as running on this Mac",
				);
				const pid = Number(readFileSync(file, "utf8"));
				await clickPlace(app, "Cloud");
				await eventually(
					async () => (await text(app)).includes(PLAN_SHOWN),
					"the plan in the chat",
				);
				await app.waitForState(chatId, "idle");
				await app.send(YES);
				await eventually(
					() => moveQuestions(app).length,
					"the Mac's own question",
				);
				const asked = moveQuestions(app)[0]?.historyItems;
				answerMove(app, true);
				await eventually(
					async () => (await server.items(chatId)).length,
					"the chat's history in the cloud",
				);
				const cards = (
					(await server.items(chatId)) as unknown as Card[]
				).filter((item) => item.background);
				expect(cards).toHaveLength(1);
				expect(cards[0]?.background?.exitCode).toBe("interrupted");
				const said = await eventually(
					() =>
						app.model.requests.find((request) =>
							request.lastToolResult.includes("stillRunningHere"),
						)?.lastToolResult,
					"the agent told of the command left here",
				);
				expect(JSON.parse(said as string)).toMatchObject({
					moved: true,
					historyItems: asked,
					stillRunningHere: [expect.any(String)],
				});
				await app.waitForState(chatId, "idle", 30_000).catch(() => undefined);
				await app.reload();
				if (!(await app.path()).endsWith(chatId)) await app.openThread(chatId);
				await eventually(
					async () => (await text(app)).includes("Start the dev server"),
					"the cloud chat after a reload",
				);
				await delay(1500);
				expect(await text(app)).not.toContain("while commands run");
				// The move stops nothing on the Mac.
				expect(() => process.kill(pid, 0)).not.toThrow();
			} finally {
				await server.close();
			}
		},
		{ repos: ["move-app"], claudeCode: true, env: moveQuestionEnv },
	));
