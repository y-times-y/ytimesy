import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { MOVE_TO_CLOUD_TOOL } from "#/domain/move-to-cloud";
import { moveToCloudTools } from "../services/move-to-cloud-tool";
import { deviceMoveToCloud } from "./device-move-to-cloud";

let folder: string;
afterEach(() => fs.rmSync(folder, { recursive: true, force: true }));

it("a chat whose folder has no git cannot move to the cloud: one plain line, nothing sent", async () => {
	folder = fs.realpathSync(
		fs.mkdtempSync(path.join(os.tmpdir(), "yt-inplace-")),
	);
	const port = vi.fn(async (op: string) => {
		if (op === "devicePlacement") return { folder };
		throw new Error("the server was asked");
	});
	const confirm = vi.fn(async () => true);
	const createRepository = vi.fn();
	const tools = moveToCloudTools({
		turnId: "t1",
		ports: deviceMoveToCloud({
			session: {
				turn: { session_id: "abcdef12-0000-4000-8000-0000000000dd" },
				port,
				itemsFrom: vi.fn(),
			} as never,
			confirm,
			createRepository,
		}),
	});
	const result = await (
		tools[MOVE_TO_CLOUD_TOOL] as unknown as {
			execute: (input: unknown) => Promise<Record<string, unknown>>;
		}
	).execute({ action: "plan" });
	expect(result).toEqual({
		ok: false,
		error: "This folder has no git, so this chat cannot move to the cloud.",
	});
	expect(confirm).not.toHaveBeenCalled();
	expect(createRepository).not.toHaveBeenCalled();
	expect(fs.existsSync(path.join(folder, ".git"))).toBe(false);
});
