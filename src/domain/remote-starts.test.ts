import { expect, it } from "vitest";
import { isExistingChatOnDevice, remoteStartAllowed } from "./remote-starts";

const base = { deviceId: "d1", remoteStarts: false } as const;

it("allows everything while the computer accepts remote starts", () => {
	expect(
		remoteStartAllowed({ ...base, remoteStarts: true, callerDeviceId: null }),
	).toBe(true);
});

it("allows a request that proves it is this computer's own app", () => {
	expect(remoteStartAllowed({ ...base, callerDeviceId: "d1" })).toBe(true);
});

it("refuses a browser, a phone or another computer", () => {
	expect(remoteStartAllowed({ ...base, callerDeviceId: null })).toBe(false);
	expect(remoteStartAllowed({ ...base, callerDeviceId: "d2" })).toBe(false);
});

it("allows the cloud's own work (no request): it only continues chats already on the computer", () => {
	expect(remoteStartAllowed({ ...base, callerDeviceId: undefined })).toBe(true);
});

it("a queued delivery inside a request is still a delivery", () => {
	expect(
		remoteStartAllowed({ ...base, callerDeviceId: null, queuedDelivery: true }),
	).toBe(true);
});

it("allows a follow-up into an existing chat on this computer while the setting is off", () => {
	expect(
		remoteStartAllowed({ ...base, callerDeviceId: null, existingChat: true }),
	).toBe(true);
	expect(
		remoteStartAllowed({ ...base, callerDeviceId: "d2", existingChat: true }),
	).toBe(true);
	expect(
		remoteStartAllowed({ ...base, callerDeviceId: null, existingChat: false }),
	).toBe(false);
});

const chat = {
	found: true,
	executionPlace: "device",
	chatDeviceId: "d1",
	chatRole: null,
	parentSessionId: null,
};

it("an existing chat is a top-level row already placed on that same computer", () => {
	expect(isExistingChatOnDevice(chat, "d1")).toBe(true);
});

it("a missing row (a new chat), a cloud chat, another computer's chat, a Super agent and a thread are not existing chats", () => {
	expect(isExistingChatOnDevice({ ...chat, found: false }, "d1")).toBe(false);
	expect(
		isExistingChatOnDevice({ ...chat, executionPlace: "cloud" }, "d1"),
	).toBe(false);
	expect(isExistingChatOnDevice({ ...chat, chatDeviceId: null }, "d1")).toBe(
		false,
	);
	expect(isExistingChatOnDevice(chat, "d2")).toBe(false);
	expect(isExistingChatOnDevice({ ...chat, chatRole: "y2" }, "d1")).toBe(false);
	expect(
		isExistingChatOnDevice({ ...chat, parentSessionId: "parent" }, "d1"),
	).toBe(false);
});

it("a fork made on the computer is not an existing chat even though it has no parent", () => {
	expect(isExistingChatOnDevice({ ...chat, forkedHere: true }, "d1")).toBe(
		false,
	);
	expect(isExistingChatOnDevice({ ...chat, forkedHere: false }, "d1")).toBe(
		true,
	);
});
