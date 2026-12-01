import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { replayRecords } from "./replay-choice";

const sdk = vi.hoisted(() => ({
	init: vi.fn(),
	capture: vi.fn(),
	identify: vi.fn(),
	reset: vi.fn(),
	get_property: vi.fn((): string | undefined => undefined),
	startSessionRecording: vi.fn(),
	stopSessionRecording: vi.fn(),
	sessionRecordingStarted: vi.fn(() => false),
	opt_in_capturing: vi.fn(),
	opt_out_capturing: vi.fn(),
}));
vi.mock("posthog-js", () => ({ default: sdk }));

beforeEach(() => {
	vi.resetModules();
	vi.clearAllMocks();
	vi.stubGlobal("window", { location: { pathname: "/", href: "https://x/" } });
	vi.stubEnv("VITE_POSTHOG_PROJECT_TOKEN", "phc_test");
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
});

it("never records replay while a local chat is open, whatever the choice", () => {
	const base = { allowed: true, block: null, choice: "allowed" } as const;
	expect(replayRecords(base)).toBe(true);
	expect(replayRecords({ ...base, localChat: true })).toBe(false);
	expect(
		replayRecords({ ...base, localChat: true, consentRequired: true }),
	).toBe(false);
});

it("stops replay when a local chat opens, resumes when it closes, and drops its snapshots and exceptions", async () => {
	const client = await import("./client");
	client.setAnalyticsUser("user-id", { replay: true });
	await vi.waitFor(() =>
		expect(sdk.startSessionRecording).toHaveBeenCalledTimes(1),
	);
	sdk.sessionRecordingStarted.mockReturnValue(true);
	client.setLocalChatOpen(true);
	await vi.waitFor(() =>
		expect(sdk.stopSessionRecording).toHaveBeenCalledTimes(1),
	);
	const config = sdk.init.mock.calls[0][1];
	const snapshot = {
		event: "$snapshot",
		properties: { $snapshot_data: [{ type: 2, data: { node: "x" } }] },
	};
	const exception = {
		event: "$exception",
		properties: {
			$exception_list: [{ value: "ENOENT /Users/a/secret-project/app.ts" }],
		},
	};
	expect(config.before_send(structuredClone(snapshot))).toBeNull();
	expect(config.before_send(structuredClone(exception))).toBeNull();
	sdk.sessionRecordingStarted.mockReturnValue(false);
	client.setLocalChatOpen(false);
	await vi.waitFor(() =>
		expect(sdk.startSessionRecording).toHaveBeenCalledTimes(2),
	);
	expect(config.before_send(structuredClone(snapshot))).not.toBeNull();
});

it("keeps the local chat open until every view holding it has released it (Main and its side chat)", async () => {
	const client = await import("./client");
	client.setAnalyticsUser("user-id", { replay: true });
	await vi.waitFor(() => expect(sdk.init).toHaveBeenCalled());
	const main = client.holdLocalChatOpen();
	const side = client.holdLocalChatOpen();
	side();
	side();
	const config = sdk.init.mock.calls.at(-1)?.[1];
	const snapshot = {
		event: "$snapshot",
		properties: { $snapshot_data: [{ type: 2, data: { node: "x" } }] },
	};
	// The side chat closed; Main is still a local chat.
	expect(config.before_send(structuredClone(snapshot))).toBeNull();
	main();
	expect(config.before_send(structuredClone(snapshot))).not.toBeNull();
});
