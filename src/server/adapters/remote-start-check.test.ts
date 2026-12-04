import { beforeEach, expect, it, vi } from "vitest";
import { REMOTE_STARTS_REFUSAL } from "#/domain/remote-starts";
import { withCallerDevice, withWebRequestDevice } from "./caller-device";

/**
 * A message into a chat on a computer (the composer's send while a turn
 * runs) while "Let my other devices start chats here" is off: allowed for a
 * chat that already lives there, refused for anything else.
 */
const mocks = vi.hoisted(() => ({
	existing: vi.fn(),
	placement: vi.fn(),
	starts: vi.fn(),
}));
vi.mock("./local-devices", () => ({
	chatIsExistingOnDevice: mocks.existing,
	chatPlacement: mocks.placement,
	deviceRemoteStarts: mocks.starts,
}));

const { assertRemoteStartForChat } = await import("./remote-start-check");

const DEVICE = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
	mocks.existing.mockReset().mockResolvedValue(true);
	mocks.placement
		.mockReset()
		.mockResolvedValue({ place: "device", deviceId: DEVICE, folder: "/x" });
	mocks.starts.mockReset().mockResolvedValue(false);
});

it("lets a browser message an existing chat on the computer while the setting is off", async () => {
	await withCallerDevice(null, () => assertRemoteStartForChat("u", "c"));
	expect(mocks.existing).toHaveBeenCalledWith("u", "c", DEVICE);
});

it("refuses a fork, a Y2 thread or any chat that is not an existing one there", async () => {
	mocks.existing.mockResolvedValue(false);
	await expect(
		withCallerDevice(null, () => assertRemoteStartForChat("u", "c")),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
});

it("a device header it cannot verify (spoofed or another user's) is a browser, and a chat that is not the user's is not existing", async () => {
	mocks.existing.mockResolvedValue(false);
	await expect(
		withWebRequestDevice(new Headers({ "x-ytimesy-device": "ytdi1.a.b" }), () =>
			assertRemoteStartForChat("u", "c"),
		),
	).rejects.toThrow(REMOTE_STARTS_REFUSAL);
});

it("passes a revoked or foreign computer through to the existing gates (no setting row)", async () => {
	mocks.starts.mockResolvedValue(null);
	await withCallerDevice(null, () => assertRemoteStartForChat("u", "c"));
	expect(mocks.existing).not.toHaveBeenCalled();
});

it("does not look at the chat row when the setting is on or the caller is that computer", async () => {
	mocks.starts.mockResolvedValue(true);
	await withCallerDevice(null, () => assertRemoteStartForChat("u", "c"));
	mocks.starts.mockResolvedValue(false);
	await withCallerDevice(DEVICE, () => assertRemoteStartForChat("u", "c"));
	expect(mocks.existing).not.toHaveBeenCalled();
});
