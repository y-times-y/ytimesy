import { expect, it, vi } from "vitest";

const captureAnalytics = vi.fn();
vi.mock("./client", () => ({ captureAnalytics }));

it("counts a stopped send once per reason", async () => {
	const { noteSendStopped } = await import("./send-stopped");
	noteSendStopped("no_model");
	noteSendStopped("no_model");
	noteSendStopped("no_folder");
	expect(captureAnalytics.mock.calls).toEqual([
		["send_stopped", { reason: "no_model" }],
		["send_stopped", { reason: "no_folder" }],
	]);
});
