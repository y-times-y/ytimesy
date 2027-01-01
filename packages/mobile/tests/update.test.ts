import { beforeEach, expect, test, vi } from "vitest";

const phone = vi.hoisted(() => ({ OS: "android", build: 90 }));
vi.mock("react-native", () => ({ AppState: {}, Linking: {}, Platform: phone }));
vi.mock("@/lib/config", () => ({
	get APP_BUILD() {
		return phone.build;
	},
	BASE_URL: "https://x.test",
	PUSH_TOKEN: null,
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
	answer.mockReset();
	vi.stubGlobal("fetch", async () => ({ json: async () => answer() }));
});

test.each([
	[91, true],
	[90, false],
	[89, false],
	[undefined, false],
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
])("not asked on %s with build %s", async (os, build) => {
	phone.OS = os;
	phone.build = build;
	const { checkForUpdate } = await start();
	await checkForUpdate(HOUR);
	expect(answer).not.toHaveBeenCalled();
});
