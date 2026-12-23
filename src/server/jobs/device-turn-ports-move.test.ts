import { describe, expect, it, vi } from "vitest";
import { type LocalProvider, localRevision } from "#/domain/local-route";
import { chatMoveTools } from "../services/move-to-cloud-tool";
import { deviceTurnPorts } from "./device-turn-ports";
import type { TurnBoxTurnSession } from "./turn-box-client";

const LINE =
	"Move to cloud is not available for chats that stay on this computer yet.";

const build = (
	standalone: boolean,
	canMoveToCloud = false,
	provider: LocalProvider = "openai",
) => {
	const port = vi.fn(async () => {
		throw new Error("asked the server");
	});
	const confirmMove = vi.fn(async () => true);
	const session = {
		turn: {
			user_id: "u1",
			session_id: "abcdef12-0000-4000-8000-0000000000cc",
			connection_revision: localRevision(provider),
		},
		isStandalone: standalone,
		canMoveToCloud: standalone && canMoveToCloud,
		port,
		itemsFrom: vi.fn(),
		modelSdkSettings: () => ({}),
		adapters: () => ({}),
		edgeOrigin: () => "https://edge.test",
		claudeRelay: () => undefined,
	} as unknown as TurnBoxTurnSession;
	const ports = deviceTurnPorts(session, {
		logins: { apiKey: async () => "key" },
		workspace: (() => {
			throw new Error("unused");
		}) as never,
		commit: async () => undefined,
		confirmMove,
	});
	return { ports, port, confirmMove };
};

describe("move_to_cloud on a turn that runs on this computer alone", () => {
	it("is refused with one line from the plan on, before anything is read or asked", async () => {
		const { ports, port, confirmMove } = build(true);
		const moveToCloud = (await ports).moveToCloud;
		await expect(moveToCloud?.plan("t1")).rejects.toThrow(LINE);
		await expect(
			moveToCloud?.move({
				turnId: "t1",
				planId: "p1",
				files: [],
				secrets: [],
			} as never),
		).rejects.toThrow(LINE);
		expect(port).not.toHaveBeenCalled();
		expect(confirmMove).not.toHaveBeenCalled();
	});

	it("is the real move, not the refusal, when the computer has a server step to create the cloud chat", async () => {
		const { ports } = build(true, true);
		const moveToCloud = (await ports).moveToCloud;
		// It gets as far as looking for the chat's folder (nothing on this fake), not the refusal line.
		await expect(moveToCloud?.plan("t1")).rejects.not.toThrow(LINE);
	});

	it("is the ordinary move for a turn with a server session", async () => {
		const { ports } = build(false);
		const moveToCloud = (await ports).moveToCloud;
		await expect(moveToCloud?.plan("t1")).rejects.not.toThrow(LINE);
	});

	it.each(["xai", "anthropic", "openai"] as const)(
		"is offered to a chat on %s",
		async (provider) => {
			const { moveToCloud } = await build(true, true, provider).ports;
			expect(
				Object.keys(
					chatMoveTools({ rootChat: true, turnId: "t1", ports: moveToCloud }),
				),
			).toEqual(["move_to_cloud"]);
			await expect(moveToCloud?.plan("t1")).rejects.not.toThrow(LINE);
		},
	);
});
