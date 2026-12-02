import { beforeEach, describe, expect, it, vi } from "vitest";

const adapter = vi.hoisted(() => ({
	place: vi.fn(),
	archive: vi.fn(),
	Refused: class YSquaredPlaceRefused extends Error {},
}));
vi.mock("../adapters/local-devices", () => ({
	listLocalDevices: async () => [],
	deviceSeenRecently: () => true,
	createLocalDevice: vi.fn(),
	LocalDeviceLimit: class LocalDeviceLimit extends Error {},
	localDeviceActive: vi.fn(),
	placeChatInCloud: vi.fn(),
	revokeLocalDevice: vi.fn(),
	chatPlacement: vi.fn(),
	moveChatToDevice: vi.fn(),
	MoveToDeviceRefused: class extends Error {},
	placeYSquaredOnComputer: adapter.place,
	archiveComputerYSquared: adapter.archive,
	defaultYSquaredComputer: vi.fn(),
	YSquaredPlaceRefused: adapter.Refused,
}));

const { moveYSquaredToCloud, moveYSquaredToComputer, LocalDevicesUnavailable } =
	await import("./local-devices");

beforeEach(() => {
	vi.stubEnv("YTIMESY_LOCAL_DEVICES", "*");
	adapter.place.mockReset();
	adapter.archive.mockReset();
});

const target = {
	deviceId: "d1",
	folder: "/Users/a/app",
	modelId: "local/openai/gpt-6",
};

describe("moving Y² to a computer", () => {
	it("places it and answers its chat id", async () => {
		adapter.place.mockResolvedValue("y2");
		expect(await moveYSquaredToComputer("u", "p", target)).toEqual({
			id: "y2",
		});
		expect(adapter.place).toHaveBeenCalledWith({
			userId: "u",
			projectId: "p",
			...target,
		});
	});

	it("says why in the person's words (offline, busy, no such model)", async () => {
		adapter.place.mockRejectedValue(new Error("Laptop is offline."));
		await expect(moveYSquaredToComputer("u", "p", target)).rejects.toThrow(
			LocalDevicesUnavailable,
		);
	});

	it("is off for an account without local chats", async () => {
		vi.stubEnv("YTIMESY_LOCAL_DEVICES", "someone-else");
		await expect(moveYSquaredToComputer("u", "p", target)).rejects.toThrow(
			LocalDevicesUnavailable,
		);
		expect(adapter.place).not.toHaveBeenCalled();
	});
});

describe("moving Y² back to the cloud", () => {
	it("archives the computer's Y² and makes a fresh one", async () => {
		adapter.archive.mockResolvedValue(true);
		const ensure = vi.fn(async () => "fresh");
		expect(await moveYSquaredToCloud("u", "p", ensure)).toEqual({
			moved: true,
			id: "fresh",
		});
		expect(ensure).toHaveBeenCalledWith("u", "p");
	});

	it("does nothing for a Y² that is not on a computer", async () => {
		adapter.archive.mockResolvedValue(false);
		const ensure = vi.fn();
		expect(await moveYSquaredToCloud("u", "p", ensure)).toEqual({
			moved: false,
			id: null,
		});
		expect(ensure).not.toHaveBeenCalled();
	});

	it("is refused while Y² works", async () => {
		adapter.archive.mockRejectedValue(new adapter.Refused("Y² is working."));
		const ensure = vi.fn();
		await expect(moveYSquaredToCloud("u", "p", ensure)).rejects.toThrow(
			"Y² is working.",
		);
		expect(ensure).not.toHaveBeenCalled();
	});
});
