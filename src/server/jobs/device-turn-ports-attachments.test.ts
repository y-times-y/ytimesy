import { describe, expect, it, vi } from "vitest";
import { WorkspaceId } from "#/domain/ids";
import { localRevision } from "#/domain/local-route";
import type { WorkspaceMachines } from "../services/workspace-machines";
import { deviceTurnPorts } from "./device-turn-ports";
import type { TurnBoxTurnSession } from "./turn-box-client";

/**
 * A chat on a computer: the app wrote the attached files itself when the
 * message was sent (local-send.ts), so the turn only checks they are there
 * on this computer. The edge refuses to write files for a computer's turn
 * (it has no cloud machine), so asking it only fails and logs a warning.
 */
describe("attached files in a chat on a computer", () => {
	it("are checked on this computer, never sent to the edge to write", async () => {
		const port = vi.fn(async () => null);
		const session = {
			turn: {
				user_id: "u1",
				session_id: "s1",
				connection_revision: localRevision("openai"),
			},
			port,
			modelSdkSettings: () => ({}),
			adapters: () => ({}),
			edgeOrigin: () => "https://edge.test",
			claudeRelay: () => undefined,
		} as unknown as TurnBoxTurnSession;
		const ports = await deviceTurnPorts(session, {
			logins: { apiKey: async () => "key" },
			workspace: (() => {
				throw new Error("unused");
			}) as never,
			commit: async () => undefined,
		});
		const attachment = {
			id: "55555555-5555-4555-8555-555555555555",
			name: "shot.png",
			mediaType: "image/png",
			size: 4,
		};
		const path = `/tmp/ytimesy-attachments/${attachment.id}/${attachment.name}`;
		const commands: string[] = [];
		const machines = {
			exec: async (_vm: unknown, command: string) => {
				commands.push(command);
				// The file the app wrote at send time is there.
				return { exitCode: 0, stdout: `${path}\n`, stderr: "" };
			},
		} as unknown as WorkspaceMachines;
		await ports.materializeMessageAttachments(
			machines,
			WorkspaceId("local"),
			"u1",
			"s1",
			[attachment],
		);
		expect(port).not.toHaveBeenCalled();
		expect(commands).toHaveLength(1);
		expect(commands[0]).toContain(path);
	});
});
