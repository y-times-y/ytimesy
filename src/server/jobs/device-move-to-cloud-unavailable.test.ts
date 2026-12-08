import { expect, it, vi } from "vitest";
import { MOVE_TO_CLOUD_TOOL } from "#/domain/move-to-cloud";
import { moveToCloudTools } from "../services/move-to-cloud-tool";
import { deviceMoveToCloud } from "./device-move-to-cloud";

const LINE =
	"Move to cloud is not available for chats that stay on this computer yet.";

const run = (tools: ReturnType<typeof moveToCloudTools>, input: unknown) =>
	(
		tools[MOVE_TO_CLOUD_TOOL] as unknown as {
			execute: (input: unknown) => Promise<Record<string, unknown>>;
		}
	).execute(input);

/** A local-only turn: the session answers nothing, so any use of it would show. */
function localOnlyTools() {
	const port = vi.fn(async () => {
		throw new Error("the server was asked");
	});
	const confirm = vi.fn(async () => true);
	const createRepository = vi.fn();
	const session = {
		turn: { session_id: "abcdef12-0000-4000-8000-0000000000cc" },
		port,
		itemsFrom: vi.fn(),
	} as never;
	const tools = moveToCloudTools({
		turnId: "t1",
		ports: deviceMoveToCloud({
			session,
			unavailable: LINE,
			confirm,
			createRepository,
		}),
	});
	return { tools, port, confirm, createRepository };
}

it("a local-only turn's plan is refused with one line, and nothing is looked at or sent", async () => {
	const { tools, port, confirm, createRepository } = localOnlyTools();
	const result = await run(tools, { action: "plan" });
	expect(result).toEqual({ ok: false, error: LINE });
	expect(port).not.toHaveBeenCalled();
	expect(confirm).not.toHaveBeenCalled();
	expect(createRepository).not.toHaveBeenCalled();
});

it("a local-only turn's move is refused the same way: no dialog, no push, no repository", async () => {
	const { tools, port, confirm, createRepository } = localOnlyTools();
	const result = await run(tools, {
		action: "move",
		planId: "p1",
		files: [],
		secrets: [],
	});
	expect(result).toEqual({ ok: false, error: LINE });
	expect(port).not.toHaveBeenCalled();
	expect(confirm).not.toHaveBeenCalled();
	expect(createRepository).not.toHaveBeenCalled();
});
