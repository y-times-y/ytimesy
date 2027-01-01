import { beforeEach, describe, expect, it, vi } from "vitest";

/** The owner's list of computers: what each offers and whether it is online. */
const rows = vi.hoisted(() => ({ list: [] as unknown[] }));
const moves = vi.hoisted(() => ({
	move: vi.fn(),
	Refused: class MoveToDeviceRefused extends Error {},
}));
const remote = vi.hoisted(() => ({
	starts: false as boolean | null,
	set: vi.fn(async () => true),
	setReads: vi.fn(async () => true),
	revoked: vi.fn(async () => false),
}));
vi.mock("../adapters/local-devices", () => ({
	listLocalDevices: async () => rows.list,
	deviceSeenRecently: (seen: Date | null, now: number) =>
		seen !== null && now - new Date(seen).getTime() < 60_000,
	createLocalDevice: vi.fn(),
	LocalDeviceLimit: class LocalDeviceLimit extends Error {},
	localDeviceActive: vi.fn(),
	placeChatInCloud: vi.fn(),
	revokeLocalDevice: vi.fn(),
	chatPlacement: vi.fn(),
	moveChatToDevice: moves.move,
	MoveToDeviceRefused: moves.Refused,
	deviceRemoteAccess: async () =>
		remote.starts === null ? null : { starts: remote.starts, reads: true },
	setDeviceRemoteStarts: remote.set,
	setDeviceRemoteReads: remote.setReads,
	localDeviceRevoked: remote.revoked,
}));

const {
	localDevicesView,
	moveChatToComputer,
	renewLocalDevice,
	setRemoteReads,
	setRemoteStarts,
} = await import("./local-devices");
const { withCallerDevice } = await import("../adapters/caller-device");

const NOW = Date.parse("2026-11-30T12:00:00Z");
const caps = {
	providers: ["openai"],
	folders: [{ name: "app", path: "/Users/a/app" }],
};

beforeEach(() => {
	vi.stubEnv("YTIMESY_LOCAL_DEVICES", "*");
});

describe("the list of computers", () => {
	it("carries what each offers and whether it is online", async () => {
		rows.list = [
			{
				id: "d1",
				name: "Mac",
				platform: "darwin",
				running: 0,
				last_seen_at: new Date(NOW - 5_000),
				capabilities: caps,
			},
			{
				id: "d2",
				name: "Old",
				platform: "win32",
				running: 0,
				last_seen_at: new Date(NOW - 600_000),
				capabilities: null,
			},
		];
		const view = await localDevicesView("alice", NOW);
		expect(view.enabled).toBe(true);
		// The rollout flag of content-free chats, for Settings' copy.
		expect(view.enabled && view.localFirst).toBe(false);
		vi.stubEnv("YTIMESY_LOCAL_FIRST", "alice");
		const on = await localDevicesView("alice", NOW);
		expect(on.enabled && on.localFirst).toBe(true);
		expect(view.devices.map((d) => [d.id, d.online, d.capabilities])).toEqual([
			["d1", true, caps],
			["d2", false, null],
		]);
	});

	it("for a local-only user shows no folder name, path or repository, and says so", async () => {
		rows.list = [
			{
				id: "d1",
				name: "Mac",
				platform: "darwin",
				running: 0,
				last_seen_at: new Date(NOW - 5_000),
				capabilities: {
					providers: ["openai"],
					folders: [{ name: "app", path: "/Users/a/app", repo: "a/app" }],
				},
			},
		];
		const off = await localDevicesView("alice", NOW);
		expect(off.enabled && off.localOnly).toBe(false);
		expect(off.devices[0]?.capabilities).toEqual({
			providers: ["openai"],
			folders: [{ name: "app", path: "/Users/a/app", repo: "a/app" }],
		});
		vi.stubEnv("YTIMESY_LOCAL_FIRST", "alice");
		vi.stubEnv("YTIMESY_LOCAL_ONLY", "alice");
		const on = await localDevicesView("alice", NOW);
		expect(on.enabled && on.localOnly).toBe(true);
		expect(on.devices[0]?.capabilities).toEqual({ providers: ["openai"] });
		expect(JSON.stringify(on)).not.toContain("/Users/a");
		expect(JSON.stringify(on)).not.toContain("a/app");
		// Another user on the same server is not affected.
		const other = await localDevicesView("bob", NOW);
		expect(other.enabled && other.localOnly).toBe(false);
	});

	it("says local chats are off, with no computers, when the server has them off", async () => {
		vi.stubEnv("YTIMESY_LOCAL_DEVICES", "");
		expect(await localDevicesView("alice", NOW)).toEqual({
			enabled: false,
			devices: [],
		});
	});
});

describe("moving a cloud chat to a computer", () => {
	const input = { deviceId: "d1", folder: "/Users/a/app" };

	it("passes the move through and gives the branch back", async () => {
		moves.move.mockResolvedValueOnce({ branch: "ytimesy/fix" });
		expect(await moveChatToComputer("alice", "s1", input)).toEqual({
			branch: "ytimesy/fix",
		});
		expect(moves.move).toHaveBeenCalledWith({
			userId: "alice",
			sessionId: "s1",
			...input,
		});
	});

	it("shows a refusal as a message the page can read", async () => {
		moves.move.mockRejectedValueOnce(
			new moves.Refused("Stop the running turn before moving the chat."),
		);
		await expect(
			moveChatToComputer("alice", "s1", input),
		).rejects.toMatchObject({
			name: "LocalDevicesUnavailable",
			message: "Stop the running turn before moving the chat.",
		});
	});

	it("is refused when local chats are off for the account", async () => {
		vi.stubEnv("YTIMESY_LOCAL_DEVICES", "");
		await expect(moveChatToComputer("alice", "s1", input)).rejects.toThrow(
			/not enabled/,
		);
	});
});

describe("remote starts", () => {
	const input = { deviceId: "d1", folder: "/Users/a/app" };
	beforeEach(() => {
		remote.starts = false;
		remote.set.mockClear();
		remote.revoked.mockReset().mockResolvedValue(false);
	});

	it("lists each computer's setting, off unless it was turned on", async () => {
		rows.list = [
			{
				id: "d1",
				name: "Mac",
				platform: "darwin",
				running: 0,
				last_seen_at: new Date(NOW),
				capabilities: null,
				remote_starts: true,
			},
			{
				id: "d2",
				name: "Old",
				platform: null,
				running: 0,
				last_seen_at: null,
				capabilities: null,
				remote_starts: false,
			},
		];
		const view = await localDevicesView("alice", NOW);
		expect(view.devices.map((d) => [d.id, d.remoteStarts])).toEqual([
			["d1", true],
			["d2", false],
		]);
	});

	it("turns it on only from the app on that same computer", async () => {
		await expect(
			withCallerDevice(null, () => setRemoteStarts("alice", "d1", true)),
		).rejects.toThrow(/on that computer/);
		await expect(
			withCallerDevice("d2", () => setRemoteStarts("alice", "d1", true)),
		).rejects.toThrow(/on that computer/);
		expect(remote.set).not.toHaveBeenCalled();
		await withCallerDevice("d1", () => setRemoteStarts("alice", "d1", true));
		expect(remote.set).toHaveBeenCalledWith("alice", "d1", true);
	});

	it("turns it off from anywhere, a browser included", async () => {
		await withCallerDevice(null, () => setRemoteStarts("alice", "d1", false));
		expect(remote.set).toHaveBeenCalledWith("alice", "d1", false);
	});

	it("lets other devices see the chats again only from the app on that computer; off works from anywhere", async () => {
		for (const caller of [null, "d2"])
			await expect(
				withCallerDevice(caller, () => setRemoteReads("alice", "d1", true)),
			).rejects.toThrow(/on that computer/);
		expect(remote.setReads).not.toHaveBeenCalled();
		await withCallerDevice("d1", () => setRemoteReads("alice", "d1", true));
		expect(remote.setReads).toHaveBeenLastCalledWith("alice", "d1", true);
		await withCallerDevice(null, () => setRemoteReads("alice", "d1", false));
		expect(remote.setReads).toHaveBeenLastCalledWith("alice", "d1", false);
	});

	it("refuses to move a chat to a computer from another device while it is off", async () => {
		await expect(
			withCallerDevice(null, () => moveChatToComputer("alice", "s1", input)),
		).rejects.toMatchObject({
			name: "LocalDevicesUnavailable",
			message: expect.stringMatching(/other devices/),
		});
		expect(moves.move).not.toHaveBeenCalled();
		moves.move.mockResolvedValueOnce({ branch: "b" });
		await withCallerDevice("d1", () =>
			moveChatToComputer("alice", "s1", input),
		);
		expect(moves.move).toHaveBeenCalledOnce();
	});

	it("says a removed computer was turned off, so the app does not pair it again by itself", async () => {
		const active = (await import("../adapters/local-devices"))
			.localDeviceActive as ReturnType<typeof vi.fn>;
		active.mockResolvedValue(false);
		remote.revoked.mockResolvedValue(true);
		vi.stubEnv("TURN_BOX_EDGE_PRIVATE_KEY", "x");
		vi.stubEnv("TURN_BOX_EDGE_PUBLIC_KEY", "y");
		await expect(renewLocalDevice("alice", "d1")).rejects.toThrow(
			"COMPUTER_TURNED_OFF",
		);
		// Not removed, just not in this account (a reset database, another account).
		remote.revoked.mockResolvedValue(false);
		await expect(renewLocalDevice("alice", "d1")).rejects.toThrow(
			/not in your account/,
		);
	});
});
