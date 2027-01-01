import { beforeEach, expect, test, vi } from "vitest";

const stored = vi.hoisted(() => new Map<string, unknown>());
vi.mock("react-native", () => ({ Platform: { OS: "android", Version: 35 } }));
vi.mock("@/lib/installed", () => ({ APP_RUNS: "90 ab12cd34" }));
vi.mock("@/lib/config", () => ({
	APP_VERSION: "0.1.0",
	BASE_URL: "https://x.test",
}));
vi.mock("@/lib/storage", () => ({
	readStored: (key: string) => stored.get(key) ?? null,
	removeStored: (key: string) => stored.delete(key),
	writeStoredNow: (key: string, value: unknown) => stored.set(key, value),
}));

type Handler = (error: unknown, fatal?: boolean) => void;
let handler: Handler;
const before = vi.fn();
const fetched = vi.fn(async (_url: string, _init: RequestInit) => ({ ok: true }));
const sent = () => fetched.mock.calls.map(([, init]) => JSON.parse(String(init.body)));

async function start() {
	vi.resetModules();
	handler = before;
	const reports = await import("@/lib/crash-reports");
	reports.watchCrashes();
	await new Promise((done) => setTimeout(done, 5));
	return reports;
}

beforeEach(() => {
	stored.clear();
	vi.clearAllMocks();
	vi.stubGlobal("__DEV__", false);
	vi.stubGlobal("fetch", fetched);
	vi.stubGlobal("ErrorUtils", {
		getGlobalHandler: () => handler,
		setGlobalHandler: (next: Handler) => {
			handler = next;
		},
	});
});

test("a crash is kept as the app closes, and told once at the next start", async () => {
	await start();
	handler(new Error("boom"), true);
	expect(before).toHaveBeenCalled();
	expect(sent()).toEqual([]);
	await start();
	expect(sent()).toMatchObject([
		{ kind: "phone-fatal", message: "boom", build: "0.1.0 (90 ab12cd34)", platform: "android 35" },
	]);
	await start();
	expect(sent()).toHaveLength(1);
});

test("one that could not be told is kept for the next start", async () => {
	await start();
	handler(new Error("boom"), true);
	fetched.mockRejectedValueOnce(new Error("offline"));
	await start();
	expect(stored.size).toBe(1);
	await start();
	expect(stored.size).toBe(0);
});

test("no session, and no long quote of what was typed, in message or stack", async () => {
	const { reportError } = await start();
	reportError(new Error('Bad reply "my secret plan for the whole company"'), "phone-screen");
	const [, init] = fetched.mock.calls[0];
	expect(JSON.stringify(init)).not.toContain("secret plan");
	expect(JSON.stringify(init.headers)).not.toMatch(/cookie/i);
	expect(sent()[0].message).toBe('Bad reply "..."');
});

test("a screen that fails again and again is told a few times only", async () => {
	const { reportError } = await start();
	for (let i = 0; i < 50; i++) reportError(new Error("again"), "phone-screen");
	expect(fetched).toHaveBeenCalledTimes(5);
});
