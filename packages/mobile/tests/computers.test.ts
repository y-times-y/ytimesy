import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ call: vi.fn(), readComputer: vi.fn() }));
vi.mock("@/lib/api", () => ({
	ApiError: class extends Error {},
	call: mocks.call,
	errorMessage: (error: Error) => error.message,
	getJson: vi.fn(async () => []),
	setSession: () => undefined,
	watchSession: () => undefined,
}));
vi.mock("@/lib/computer", () => ({
	ComputerRefused: class extends Error {
		constructor(readonly code: string) {
			super(code);
		}
	},
	readComputer: mocks.readComputer,
}));
vi.mock("@/lib/config", () => ({ DEV_SESSION: "test" }));
vi.mock("@/lib/sign-in", () => ({ loadSession: () => null, storeSession: async () => undefined }));
vi.mock("@/lib/storage", () => ({ clearStored() {}, readStored: () => null, writeStored() {} }));

const { ComputerRefused } = await import("@/lib/computer");
const { askComputerAgain, readComputers, useApp } = await import("@/stores/app");

const mac = { id: "mac", name: "MacBook", online: true };
const home = (device = mac) => ({
	projects: [{ id: "shop", fullName: "shop", branch: "", computer: { device, folderId: "folder" } }],
	chats: [{ id: "here", projectId: "shop", title: "Here", turnStatus: "idle", deviceId: device.id }],
});
let devices: (typeof mac)[];
const ids = () => useApp.getState().chats.map(({ id }) => id);
const notes = () => useApp.getState().computers.map(({ state }) => state);

beforeEach(async () => {
	devices = [mac];
	mocks.call.mockImplementation(async () => ({ enabled: true, localOnly: true, devices }));
	mocks.readComputer.mockReset();
	mocks.readComputer.mockImplementation(async (device: typeof mac) => home(device));
	useApp.setState({
		computers: [],
		projects: [{ id: "web", fullName: "acme/web", branch: "main" }],
		chats: [{ id: "cloud", projectId: "web", title: "Cloud", turnStatus: "idle" }],
	});
	await askComputerAgain("mac");
});

describe("computers in the sidebar", () => {
	it("their threads are listed beside the account's", () => {
		expect(ids().sort()).toEqual(["cloud", "here"]);
		expect(notes()).toEqual([]);
	});

	it("one that went off lists nothing, and its project stays known", async () => {
		devices = [{ ...mac, online: false }];
		await readComputers(true);
		expect(ids()).toEqual(["cloud"]);
		expect(notes()).toEqual(["off"]);
		expect(useApp.getState().projects.find(({ id }) => id === "shop")?.computer?.device.online).toBe(false);
	});

	it("one that said no is asked again only when the person wants it", async () => {
		mocks.readComputer.mockImplementation(async () => {
			throw new ComputerRefused("denied");
		});
		await readComputers(true);
		await readComputers(true);
		expect(notes()).toEqual(["denied"]);
		const before = mocks.readComputer.mock.calls.length;
		await readComputers(true);
		expect(mocks.readComputer.mock.calls.length).toBe(before);
		mocks.readComputer.mockImplementation(async (device: typeof mac) => home(device));
		await askComputerAgain("mac");
		expect(notes()).toEqual([]);
		expect(ids()).toContain("here");
	});

	it("a slow answer keeps the threads already shown", async () => {
		mocks.readComputer.mockImplementation(async () => {
			throw new ComputerRefused("slow-computer");
		});
		await readComputers(true);
		expect(ids()).toContain("here");
		expect(notes()).toEqual([]);
	});

	it("a thread that moved to the cloud is listed once", async () => {
		useApp.setState({ chats: [{ id: "here", projectId: "web", title: "Moved", turnStatus: "idle" }] });
		await readComputers(true);
		expect(useApp.getState().chats.map(({ title }) => title)).toEqual(["Moved"]);
	});

	it("one taken off the account goes with all it had", async () => {
		devices = [];
		await readComputers(true);
		expect(useApp.getState().projects.map(({ id }) => id)).toEqual(["web"]);
		expect(ids()).toEqual(["cloud"]);
	});
});
