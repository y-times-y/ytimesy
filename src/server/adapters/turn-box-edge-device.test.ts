import { expect, it, vi } from "vitest";
import { TurnBoxPortForbidden } from "#/domain/turn-box-protocol";
import { createTurnBoxEdgeOps } from "./turn-box-edge";

/**
 * Which runner may call which port (docs/local-execution.md): a cloud box
 * never gets a local chat's secret values or saves secrets, and a device
 * never acts on a cloud machine. Refused before anything is read.
 */
const turn = (executor: string) =>
	({
		id: "22222222-2222-4222-8222-222222222222",
		session_id: "11111111-1111-4111-8111-111111111111",
		user_id: "alice",
		lease_id: "33333333-3333-4333-8333-333333333333",
		executor,
		device_id:
			executor === "device" ? "44444444-4444-4444-8444-444444444444" : null,
	}) as never;

it("keeps a local chat's secrets to the computer running it", async () => {
	const scope = vi.fn();
	const ops = createTurnBoxEdgeOps(scope as never);
	// move_to_cloud's ports (history, push result, the flip) are the computer's alone.
	for (const op of [
		"deviceProjectSecrets",
		"deviceSaveSecret",
		"deviceMoveState",
		"deviceMoveHistory",
		"deviceMoveCommit",
	] as const)
		await expect(
			ops.port(turn("node"), op, {} as never),
		).rejects.toBeInstanceOf(TurnBoxPortForbidden);
	await expect(
		ops.port(turn("device"), "writeSecretsToVm", {} as never),
	).rejects.toBeInstanceOf(TurnBoxPortForbidden);
	// Nothing reached the database for a refused call.
	expect(scope).not.toHaveBeenCalled();
});
