import { expect, it } from "vitest";
import {
	FORK_COMPUTER_REMOVED_REFUSAL,
	FORK_OF_LOCAL_CHAT_REFUSAL,
	forkPlacement,
} from "./conversation-fork";

const base = {
	executionPlace: "cloud" as const,
	deviceId: null,
	folder: null,
	everRanOnDevice: false,
	deviceAvailable: false,
};

it("forks a cloud chat into the cloud", () => {
	expect(forkPlacement(base)).toEqual({ kind: "cloud" });
});

it("a fork of a chat on a computer follows it: same computer and folder", () => {
	expect(
		forkPlacement({
			...base,
			executionPlace: "device",
			deviceId: "d1",
			folder: "/work/app",
			everRanOnDevice: true,
			deviceAvailable: true,
		}),
	).toEqual({ kind: "device", deviceId: "d1", folder: "/work/app" });
});

it("refuses a fork whose computer was removed", () => {
	expect(
		forkPlacement({
			...base,
			executionPlace: "device",
			deviceId: null,
			everRanOnDevice: true,
		}),
	).toEqual({ kind: "refused", message: FORK_COMPUTER_REMOVED_REFUSAL });
	expect(
		forkPlacement({
			...base,
			executionPlace: "device",
			deviceId: "d1",
			deviceAvailable: false,
		}),
	).toEqual({ kind: "refused", message: FORK_COMPUTER_REMOVED_REFUSAL });
});

it("refuses a fork of a cloud chat that once ran on a computer", () => {
	expect(forkPlacement({ ...base, everRanOnDevice: true })).toEqual({
		kind: "refused",
		message: FORK_OF_LOCAL_CHAT_REFUSAL,
	});
});
