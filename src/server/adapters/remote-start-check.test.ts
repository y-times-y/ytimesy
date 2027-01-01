import { beforeEach, expect, it, vi } from "vitest";
import {
	CHATS_CLOSED_REFUSAL,
	REMOTE_STARTS_REFUSAL,
} from "#/domain/remote-starts";
import { withCallerDevice, withWebRequestDevice } from "./caller-device";

/**
 * A message into a chat on a computer (the composer's send while a turn
 * runs) while "Let my other devices start chats here" is off: allowed for a
 * chat that already lives there, refused for anything else.
 */
const mocks = vi.hoisted(() => ({
	existing: vi.fn(),
	placement: vi.fn(),
	access: vi.fn(),
	closed: vi.fn(),
}));
vi.mock("./local-devices", () => ({
	chatIsExistingOnDevice: mocks.existing,
	chatPlacement: mocks.placement,
	deviceRemoteAccess: mocks.access,
	chatComputerClosed: mocks.closed,
}));

const {
	assertChatOpenToCaller,
	assertRemotePlacementAllowed,
	assertRemoteStartForChat,
} = await import("./remote-start-check");

const DEVICE = "11111111-1111-4111-8111-111111111111";

beforeEach(() => {
	mocks.existing.mockReset().mockResolvedValue(true);
	mocks.placement
		.mockReset()
		.mockResolvedValue({ place: "device", deviceId: DEVICE, folder: "/x" });
	mocks.access.mockReset().mockResolvedValue({ starts: false, reads: true });
	mocks.closed.mockReset().mockResolvedValue(null);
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
	mocks.access.mockResolvedValue(null);
	await withCallerDevice(null, () => assertRemoteStartForChat("u", "c"));
	expect(mocks.existing).not.toHaveBeenCalled();
});

it("does not look at the chat row when the setting is on or the caller is that computer", async () => {
	mocks.access.mockResolvedValue({ starts: true, reads: true });
	await withCallerDevice(null, () => assertRemoteStartForChat("u", "c"));
	mocks.access.mockResolvedValue({ starts: false, reads: true });
	await withCallerDevice(DEVICE, () => assertRemoteStartForChat("u", "c"));
	expect(mocks.existing).not.toHaveBeenCalled();
});

const OTHER = "22222222-2222-4222-8222-222222222222";

it("refuses a message or a move from another device once the computer closed its chats, whatever the new-chats setting says", async () => {
	for (const starts of [true, false])
		for (const caller of [null, OTHER]) {
			mocks.access.mockResolvedValue({ starts, reads: false });
			await expect(
				withCallerDevice(caller, () => assertRemoteStartForChat("u", "c")),
			).rejects.toThrow(CHATS_CLOSED_REFUSAL);
			await expect(
				withCallerDevice(caller, () =>
					assertRemotePlacementAllowed("u", DEVICE),
				),
			).rejects.toThrow(CHATS_CLOSED_REFUSAL);
		}
	for (const caller of [DEVICE, undefined])
		await withCallerDevice(caller, () => assertRemoteStartForChat("u", "c"));
});

it("stopping a chat: refused to another device once its computer closed its chats, never to that computer or the cloud's own work", async () => {
	const stop = () => assertChatOpenToCaller("u", "c");
	await withCallerDevice(null, stop);
	expect(mocks.closed).toHaveBeenCalledWith("u", "c");
	mocks.closed.mockResolvedValue(DEVICE);
	for (const caller of [null, OTHER])
		await expect(withCallerDevice(caller, stop)).rejects.toThrow(
			CHATS_CLOSED_REFUSAL,
		);
	await withCallerDevice(DEVICE, stop);
	mocks.closed.mockClear();
	await withCallerDevice(undefined, stop);
	expect(mocks.closed).not.toHaveBeenCalled();
});
