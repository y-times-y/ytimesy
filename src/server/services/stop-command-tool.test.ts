import { expect, it, vi } from "vitest";
import { STOP_COMMAND_TOOL, stopCommandTools } from "./stop-command-tool";

it("ends a command of this chat, and none of another's", async () => {
	const stop = vi.fn(() => true);
	const execute = stopCommandTools({
		running: () => [{ commandId: "claude-mine" }],
		stop,
	})[STOP_COMMAND_TOOL]?.execute as (input: { id: string }) => Promise<unknown>;
	expect(await execute({ id: "claude-mine" })).toEqual({ stopped: true });
	await expect(execute({ id: "claude-theirs" })).rejects.toThrow(/ended/);
	expect(stop.mock.calls).toEqual([["claude-mine"]]);
});
