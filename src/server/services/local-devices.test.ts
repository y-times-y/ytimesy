import { beforeEach, describe, expect, it, vi } from "vitest";

/** The owner's list of computers: what each offers and whether it is online. */
const rows = vi.hoisted(() => ({ list: [] as unknown[] }));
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
}));

const { localDevicesView } = await import("./local-devices");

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
		expect(view.devices.map((d) => [d.id, d.online, d.capabilities])).toEqual([
			["d1", true, caps],
			["d2", false, null],
		]);
	});

	it("says local chats are off, with no computers, when the server has them off", async () => {
		vi.stubEnv("YTIMESY_LOCAL_DEVICES", "");
		expect(await localDevicesView("alice", NOW)).toEqual({
			enabled: false,
			devices: [],
		});
	});
});
