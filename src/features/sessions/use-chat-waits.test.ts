import { expect, it } from "vitest";
import type { BackgroundRun } from "#/domain/agent-panel";
import { waitedCommands } from "./use-chat-waits";

const run = (id: string, chatId: string, more: Partial<BackgroundRun> = {}) =>
	({
		id,
		chatId,
		command: "the tests",
		status: "running",
		startedAt: 0,
		wake: true,
		...more,
	}) as BackgroundRun;

it("shows the commands the chat and its waiting helpers are woken by, not a stopped helper's", () => {
	const shown = waitedCommands(
		"chat",
		[
			run("own", "chat"),
			run("server", "chat", { wake: undefined }),
			run("ended", "chat", { status: "exited" }),
			run("helper", "waits"),
			run("stopped", "stopped"),
			run("reported", "reported"),
		],
		[
			{ id: "waits", status: "waiting" },
			{ id: "stopped", status: "idle" },
			{ id: "reported", status: "done" },
		],
	);
	expect(shown.map((entry) => entry.id)).toEqual(["own", "helper"]);
});
