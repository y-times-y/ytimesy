import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ComputerEvent, createComputerController } from "./controller.ts";
import { startDevHelper } from "./dev-helper.ts";
import type { StartedHelper } from "./launchd.ts";
import type { LineTransport } from "./mcp-client.ts";

let dir: string;
beforeEach(() => {
	dir = fs.mkdtempSync(path.join(os.tmpdir(), "yt-computer-ctl-"));
	// A built helper, as helperAppPath looks for it when running from the sources.
	const exe = path.join(
		dir,
		"src",
		"computer-tools",
		"build",
		"ytimesy Computer Tools.app",
		"Contents",
		"MacOS",
	);
	fs.mkdirSync(exe, { recursive: true });
	fs.writeFileSync(path.join(exe, "ytimesy-computer-tools"), "");
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

/** A helper that answers like the real one, in memory. */
function fakeStart(
	permissions = { accessibility: false, screen_recording: false },
) {
	const started: string[] = [];
	const stopped: string[] = [];
	const start = async (input: { app: string }): Promise<StartedHelper> => {
		started.push(input.app);
		let onLine: (line: string) => void = () => undefined;
		let onClose: () => void = () => undefined;
		const transport: LineTransport = {
			send(line) {
				const message = JSON.parse(line) as {
					id?: number;
					method: string;
					params?: { name?: string };
				};
				if (message.id === undefined) return;
				const tool =
					message.method === "tools/call" ? message.params?.name : "";
				const result =
					tool === "permissions"
						? { content: [], structuredContent: permissions }
						: tool === "list_apps"
							? {
									content: [],
									structuredContent: {
										apps: [
											{
												displayName: "Notes",
												id: "com.apple.Notes",
												isRunning: true,
												pid: 10,
											},
										],
										total: 1,
									},
								}
							: tool === "get_app_state"
								? {
										content: [],
										structuredContent: { text: "my private note" },
									}
								: { serverInfo: { name: "fake" }, content: [] };
				queueMicrotask(() =>
					onLine(JSON.stringify({ jsonrpc: "2.0", id: message.id, result })),
				);
			},
			onLine: (callback) => {
				onLine = callback;
			},
			onClose: (callback) => {
				onClose = callback;
			},
			close: () => onClose(),
		};
		return {
			transport,
			stderr: () => "",
			stop: async () => {
				stopped.push(input.app);
			},
		};
	};
	return { start, started, stopped };
}

function controller(options: {
	enabled?: { value: boolean };
	platform?: NodeJS.Platform;
	start?: ReturnType<typeof fakeStart>["start"];
	idleMs?: number;
	answer?: "once" | "always";
	dir?: string;
	guide?: (pane: "accessibility" | "screen") => void;
}) {
	const enabled = options.enabled ?? { value: false };
	const events: ComputerEvent[] = [];
	const opened: string[] = [];
	const value = createComputerController({
		platform: options.platform ?? "darwin",
		packaged: false,
		resourcesPath: undefined,
		sourceDir: path.join(dir, "src"),
		userData: options.dir ?? dir,
		getEnabled: () => enabled.value,
		setEnabled: (next) => {
			enabled.value = next;
		},
		confirm: async () => options.answer ?? "once",
		push: (event) => events.push(event),
		openExternal: (url) => opened.push(url),
		...(options.guide ? { guide: options.guide } : {}),
		...(options.start ? { start: options.start } : {}),
		...(options.idleMs ? { idleMs: options.idleMs } : {}),
	});
	return { value, enabled, events, opened };
}

describe("computer controller", () => {
	it("is simply unavailable on another system, and never enabled", async () => {
		const { value } = controller({ platform: "linux" });
		expect(value.status()).toMatchObject({
			available: false,
			enabled: false,
			problem: "Computer use is not part of this build.",
		});
		const after = await value.setEnabled(true);
		expect(after.enabled).toBe(false);
	});

	it("is off by default, and turning it on starts the helper and reads its own permissions", async () => {
		const fake = fakeStart({ accessibility: true, screen_recording: false });
		const { value, events } = controller({ start: fake.start });
		expect(value.status()).toMatchObject({ available: true, enabled: false });
		expect(fake.started).toHaveLength(0);
		const status = await value.setEnabled(true);
		expect(status).toMatchObject({
			enabled: true,
			permissions: { accessibility: true, screenRecording: false },
		});
		expect(value.permissionLine()).toBe(
			"Allow Screen Recording for ytimesy Computer Tools in System Settings, then try again.",
		);
		expect(fake.started).toHaveLength(1);
		expect(events.some((event) => event.kind === "status")).toBe(true);
	});

	it("turning it off stops the helper and forgets what it reported", async () => {
		const fake = fakeStart();
		const { value, enabled } = controller({ start: fake.start });
		await value.setEnabled(true);
		await value.setEnabled(false);
		expect(enabled.value).toBe(false);
		expect(fake.stopped).toHaveLength(1);
		expect(value.status().permissions).toBeNull();
	});

	it("stops the helper after it has been idle, and starts a new one for the next call", async () => {
		const fake = fakeStart({ accessibility: true, screen_recording: true });
		const { value } = controller({ start: fake.start, idleMs: 30 });
		await value.setEnabled(true);
		await new Promise((resolve) => setTimeout(resolve, 80));
		expect(fake.stopped).toHaveLength(1);
		await value.refreshPermissions();
		expect(fake.started).toHaveLength(2);
	});

	it("opens the right System Settings pane for each permission", () => {
		const { value, opened } = controller({});
		value.openPermissionPane("accessibility");
		value.openPermissionPane("screen");
		expect(opened).toEqual([
			"x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
			"x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
		]);
	});

	it("with the panel, a press opens the panel instead of the pane alone", () => {
		const guided: string[] = [];
		const { value, opened } = controller({
			guide: (pane) => guided.push(pane),
		});
		value.openPermissionPane("screen");
		expect(guided).toEqual(["screen"]);
		expect(opened).toEqual([]);
	});

	it("asks a new helper about Screen Recording: a running one keeps macOS's first answer", async () => {
		const answers = [
			{ accessibility: true, screen_recording: false },
			{ accessibility: true, screen_recording: true },
		];
		let started = 0;
		const { value, enabled } = controller({
			start: (input) => fakeStart(answers[Math.min(started++, 1)]).start(input),
		});
		enabled.value = true;
		expect((await value.refreshPermissions()).permissions).toEqual({
			accessibility: true,
			screenRecording: true,
		});
		expect(started).toBe(2);
	});

	it("keeps an audit list on disk with the app, tool and time only, newest first, across restarts", async () => {
		const fake = fakeStart();
		const { value, enabled } = controller({ start: fake.start });
		enabled.value = true;
		value.service.beginTurn("c1", "t1", "window");
		const answer = await value.service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		expect(answer.ok).toBe(true);
		await value.service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		const list = value.audit();
		expect(list).toHaveLength(2);
		expect(list[0]).toMatchObject({
			app: "Notes",
			tool: "computer_get_app_state",
			outcome: "allowed",
		});
		expect(list[0]?.at).toBeGreaterThanOrEqual(list[1]?.at ?? 0);
		// Nothing of what was seen is kept.
		const file = path.join(dir, "computer-audit.json");
		expect(fs.readFileSync(file, "utf8")).not.toContain("my private note");
		// A new controller on the same data folder reads the list back.
		const again = controller({ start: fake.start });
		expect(again.value.audit()).toHaveLength(2);
		again.value.clearAudit();
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([]);
	});

	it("keeps the always-allowed apps on disk (names only), across restarts, until removed", async () => {
		const fake = fakeStart();
		const first = controller({ start: fake.start, answer: "always" });
		first.enabled.value = true;
		first.value.service.beginTurn("c1", "t1", "window");
		await first.value.service.call("c1", "t1", {
			tool: "computer_get_app_state",
			args: { app: "Notes" },
		});
		const apps = { name: "Notes", bundleId: "com.apple.Notes" };
		expect(first.value.alwaysAllowed()).toEqual([apps]);
		const file = path.join(dir, "computer-always-allowed.json");
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([apps]);
		// A restart reads it back, and the app is not asked about again.
		const again = controller({ start: fake.start });
		again.enabled.value = true;
		expect(again.value.alwaysAllowed()).toEqual([apps]);
		again.value.service.beginTurn("c9", "t1", "window");
		expect(again.value.service.verdictFor("c9", "t1", "window", apps)).toBe(
			"allowed",
		);
		// Removing it is saved.
		again.value.removeAlwaysAllowed("com.apple.Notes");
		expect(again.value.alwaysAllowed()).toEqual([]);
		expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual([]);
		expect(controller({ start: fake.start }).value.alwaysAllowed()).toEqual([]);
	});

	it("ignores a damaged or edited file: a blocked or sensitive app in it is never allowed", () => {
		fs.writeFileSync(
			path.join(dir, "computer-always-allowed.json"),
			JSON.stringify([
				{ name: "Terminal", bundleId: "com.apple.Terminal" },
				{ name: "1Password", bundleId: "com.1password.1password" },
				{ nope: true },
				{ name: "Notes", bundleId: "com.apple.Notes" },
			]),
		);
		expect(controller({}).value.alwaysAllowed()).toEqual([
			{ name: "Notes", bundleId: "com.apple.Notes" },
		]);
		fs.writeFileSync(path.join(dir, "computer-always-allowed.json"), "{");
		expect(controller({}).value.alwaysAllowed()).toEqual([]);
	});

	it("a driven run's stand-in helper makes computer use available on any system and answers", async () => {
		const value = createComputerController({
			platform: "linux",
			packaged: false,
			resourcesPath: undefined,
			sourceDir: path.join(dir, "none"),
			userData: dir,
			getEnabled: () => true,
			setEnabled: () => undefined,
			confirm: async () => "once",
			push: () => undefined,
			openExternal: () => undefined,
			forceAvailable: true,
			start: startDevHelper,
		});
		expect(value.status().available).toBe(true);
		const status = await value.setEnabled(true);
		expect(status.permissions).toEqual({
			accessibility: true,
			screenRecording: true,
		});
	});
});
