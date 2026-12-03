import { expect, it } from "vitest";
import { remoteStartAllowed } from "./remote-starts";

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
