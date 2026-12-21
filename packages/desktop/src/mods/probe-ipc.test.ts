import { describe, expect, it, vi } from "vitest";
import { CHANNELS } from "../channels.ts";
import { PROBE_REFUSAL, probeIpc } from "./probe-ipc.ts";

const real = () => ({
	invoke: vi.fn(async () => "answer"),
	send: vi.fn(),
	on: vi.fn(),
	removeListener: vi.fn(),
});

describe("the probe window's ipc", () => {
	it("reads the mods folder and nothing else", async () => {
		const ipc = real();
		const probe = probeIpc(ipc);
		await expect(probe.invoke(CHANNELS.modsRead)).resolves.toBe("answer");
		for (const channel of [
			CHANNELS.modsRestore,
			CHANNELS.modsSetSafeMode,
			CHANNELS.modsCrashed,
			CHANNELS.modsMarkGood,
			CHANNELS.localWake,
			CHANNELS.browserShow,
			CHANNELS.computerSetEnabled,
			CHANNELS.chatsRename,
		])
			await expect(probe.invoke(channel)).rejects.toThrow(PROBE_REFUSAL);
		expect(ipc.invoke).toHaveBeenCalledTimes(1);
	});

	it("drops every send", () => {
		const ipc = real();
		probeIpc(ipc).send(CHANNELS.localWake);
		probeIpc(ipc).send(CHANNELS.diagnosticsReport, {});
		expect(ipc.send).not.toHaveBeenCalled();
	});

	it("listens to the mods folder's changes only, never to live turn progress", () => {
		const ipc = real();
		const probe = probeIpc(ipc);
		probe.on(CHANNELS.modsChanged, () => undefined);
		probe.on(CHANNELS.localTurnProgress, () => undefined);
		probe.on(CHANNELS.computerEvent, () => undefined);
		expect(ipc.on).toHaveBeenCalledTimes(1);
		expect(ipc.on).toHaveBeenCalledWith(
			CHANNELS.modsChanged,
			expect.any(Function),
		);
	});
});
