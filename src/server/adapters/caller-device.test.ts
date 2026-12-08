import { expect, it } from "vitest";
import {
	generateTurnBoxKeyPair,
	issueDeviceIdentity,
} from "#/domain/turn-box-grant";
import {
	callerDeviceId,
	DEVICE_REQUEST_HEADER,
	withCallerDevice,
	withWebRequestDevice,
} from "./caller-device";

const DEVICE = "11111111-1111-4111-8111-111111111111";

it("names the computer a request proves it is, only for the signed-in user", async () => {
	const keys = await generateTurnBoxKeyPair();
	const env = { TURN_BOX_EDGE_PUBLIC_KEY: keys.publicKey };
	const identity = await issueDeviceIdentity(keys.privateKey, {
		userId: "alice",
		deviceId: DEVICE,
	});
	const from = (value: string | null) =>
		withWebRequestDevice(
			new Headers(value ? { [DEVICE_REQUEST_HEADER]: value } : {}),
			() => callerDeviceId("alice", env),
		);
	expect(await from(identity)).toBe(DEVICE);
	// No header, a forged one, or another user's identity: not that computer.
	expect(await from(null)).toBeNull();
	expect(await from("ytdi1.eyJ1IjoiYSJ9.c2lnbmF0dXJl")).toBeNull();
	expect(
		await withWebRequestDevice(
			new Headers({ [DEVICE_REQUEST_HEADER]: identity }),
			() => callerDeviceId("bob", env),
		),
	).toBeNull();
	// A different key (another deployment's identity) does not verify.
	const other = await generateTurnBoxKeyPair();
	expect(
		await withWebRequestDevice(
			new Headers({ [DEVICE_REQUEST_HEADER]: identity }),
			() =>
				callerDeviceId("alice", { TURN_BOX_EDGE_PUBLIC_KEY: other.publicKey }),
		),
	).toBeNull();
	// No key configured: never trusted.
	expect(
		await withWebRequestDevice(
			new Headers({ [DEVICE_REQUEST_HEADER]: identity }),
			() => callerDeviceId("alice", {}),
		),
	).toBeNull();
});

it("outside a web request there is no caller", async () => {
	expect(await callerDeviceId("alice", {})).toBeUndefined();
	expect(
		await withCallerDevice(null, () => callerDeviceId("alice")),
	).toBeNull();
});
