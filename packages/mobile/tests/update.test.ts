import { beforeEach, expect, test, vi } from "vitest";

const phone = vi.hoisted(() => ({ OS: "android", build: 90 }));
const stored = vi.hoisted(() => new Map<string, unknown>());
const expo = vi.hoisted(() => ({
	isEnabled: true,
	updateId: "built-in",
	checkForUpdateAsync: vi.fn(),
	fetchUpdateAsync: vi.fn(),
	reloadAsync: vi.fn(async () => undefined),
}));
const opened = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("react-native", () => ({
	AppState: {},
	Linking: { openURL: opened },
	Platform: phone,
}));
vi.mock("expo-updates", () => expo);
vi.mock("@/lib/installed", () => ({
	get APP_BUILD() {
		return phone.build;
	},
}));
vi.mock("@/lib/config", () => ({
	BASE_URL: "https://x.test",
	PUSH_TOKEN: null,
}));
vi.mock("@/lib/storage", () => ({
	finishWriting: async () => undefined,
	readStored: (key: string) => stored.get(key) ?? null,
	writeStored: (key: string, value: unknown) => stored.set(key, value),
}));
const answer = vi.fn();
const HOUR = 60 * 60_000;

async function start() {
	vi.resetModules();
	return import("@/stores/update");
}
beforeEach(() => {
	phone.OS = "android";
	phone.build = 90;
	stored.clear();
	vi.clearAllMocks();
	answer.mockReset();
	expo.isEnabled = true;
	expo.updateId = "built-in";
	expo.checkForUpdateAsync.mockResolvedValue({ isAvailable: false });
	vi.stubGlobal("fetch", async () => ({ json: async () => answer() }));
});

test.each([
	[91, "install"],
	[90, null],
	[89, null],
	[undefined, null],
])("the newest build %s is offered to build 90: %s", async (androidBuild, ready) => {
	answer.mockReturnValue({ androidBuild });
	const { checkForUpdate, useUpdate } = await start();
	await checkForUpdate(HOUR);
	expect(useUpdate.getState().ready).toBe(ready);
});

test("asked once an hour, and again at once after no connection", async () => {
	const { checkForUpdate } = await start();
	answer.mockImplementationOnce(() => {
		throw new Error("offline");
	});
	answer.mockReturnValue({ androidBuild: 90 });
	await checkForUpdate(HOUR);
	await checkForUpdate(HOUR + 1);
	await checkForUpdate(HOUR + 2);
	expect(answer).toHaveBeenCalledTimes(2);
	await checkForUpdate(2 * HOUR + 2);
	expect(answer).toHaveBeenCalledTimes(3);
});

test.each([
	["ios", 90],
	["android", 0],
])("no new app is asked for on %s with build %s", async (os, build) => {
	phone.OS = os;
	phone.build = build;
	const { checkForUpdate } = await start();
	await checkForUpdate(HOUR);
	expect(answer).not.toHaveBeenCalled();
});

test("the line over the message box, once closed, waits for the next version", async () => {
	answer.mockReturnValue({ androidBuild: 91 });
	const first = await start();
	await first.checkForUpdate(HOUR);
	expect(first.useUpdate.getState()).toMatchObject({
		ready: "install",
		line: true,
	});
	first.closeUpdateLine();
	// The sidebar still has it.
	expect(first.useUpdate.getState()).toMatchObject({
		ready: "install",
		line: false,
	});
	await first.checkForUpdate(3 * HOUR);
	expect(first.useUpdate.getState().line).toBe(false);

	const restarted = await start();
	await restarted.checkForUpdate(HOUR);
	expect(restarted.useUpdate.getState()).toMatchObject({
		ready: "install",
		line: false,
	});
	answer.mockReturnValue({ androidBuild: 92 });
	await restarted.checkForUpdate(3 * HOUR);
	expect(restarted.useUpdate.getState().line).toBe(true);
});

test.each(["android", "ios"])("an app left open on %s downloads a small update by itself", async (os) => {
	phone.OS = os;
	expo.checkForUpdateAsync.mockResolvedValue({ isAvailable: true });
	const { checkForUpdate } = await start();
	await checkForUpdate(HOUR);
	expect(expo.fetchUpdateAsync).toHaveBeenCalledOnce();
});

test("nothing is downloaded without an update, without the updater, or after a failure", async () => {
	const { checkForUpdate } = await start();
	await checkForUpdate(HOUR);
	expo.isEnabled = false;
	await checkForUpdate(3 * HOUR);
	expo.isEnabled = true;
	expo.checkForUpdateAsync.mockRejectedValueOnce(new Error("offline"));
	await checkForUpdate(5 * HOUR);
	expect(expo.checkForUpdateAsync).toHaveBeenCalledTimes(2);
	expect(expo.fetchUpdateAsync).not.toHaveBeenCalled();
});

test("a downloaded update asks for a restart only, before any new app", async () => {
	answer.mockReturnValue({ androidBuild: 91 });
	const { checkForUpdate, closeUpdateLine, getUpdate, updateDownloaded, useUpdate } =
		await start();
	await checkForUpdate(HOUR);
	updateDownloaded("one");
	expect(useUpdate.getState()).toMatchObject({ ready: "restart", line: true });
	getUpdate();
	await vi.waitFor(() => expect(expo.reloadAsync).toHaveBeenCalledOnce());
	expect(opened).not.toHaveBeenCalled();
	closeUpdateLine();
	expect(useUpdate.getState().line).toBe(false);
	updateDownloaded("two");
	expect(useUpdate.getState().line).toBe(true);
});

test("a new app is downloaded by the browser", async () => {
	answer.mockReturnValue({ androidBuild: 91 });
	const { checkForUpdate, getUpdate } = await start();
	await checkForUpdate(HOUR);
	getUpdate();
	expect(opened).toHaveBeenCalledWith("https://x.test/download/android");
	expect(expo.reloadAsync).not.toHaveBeenCalled();
});

test("an update that did not hold is not offered again; the next one is", async () => {
	const first = await start();
	first.updateDownloaded("broken");
	expect(first.useUpdate.getState().ready).toBe("restart");

	// It failed before its first screen: the updater went back, and downloads it once more.
	const back = await start();
	back.updateDownloaded("broken");
	expect(back.useUpdate.getState()).toMatchObject({ ready: null, line: false });
	const later = await start();
	later.updateDownloaded("broken");
	expect(later.useUpdate.getState().ready).toBeNull();

	later.updateDownloaded("repaired");
	expect(later.useUpdate.getState()).toMatchObject({ ready: "restart", line: true });
	expo.updateId = "repaired";
	const repaired = await start();
	repaired.updateDownloaded("next");
	expect(repaired.useUpdate.getState().ready).toBe("restart");
});
