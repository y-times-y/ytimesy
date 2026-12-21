import type { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import type { LocalChatsState } from "../../../src/domain/desktop-bridge.ts";
import { diagnosticsReport, diagnosticsText } from "./diagnostics.ts";
import { gitVersion } from "./local/requirements.ts";
import {
	linuxAutostartEntry,
	linuxAutostartFile,
	setLaunchAtLogin,
	startedHidden,
} from "./login-item.ts";
import {
	DEFAULT_PREFERENCES,
	readPreferences,
	writePreferences,
} from "./preferences.ts";
import { localChatsStatus, quitQuestion, trayMenuTemplate } from "./tray.ts";

const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-chrome-"));

const local = (change: Partial<LocalChatsState> = {}): LocalChatsState => ({
	paired: true,
	deviceId: "d1",
	expiresAt: null,
	runner: "running",
	running: 0,
	providers: ["anthropic"],
	folders: ["/home/ada/code/secret-project"],
	claudeCode: "2.1.0 (Claude Code)",
	git: "2.47.1",
	...change,
});

describe("preferences", () => {
	it("defaults, keeps what was saved, and ignores junk", () => {
		const folder = temp();
		expect(readPreferences(folder)).toEqual(DEFAULT_PREFERENCES);
		writePreferences(folder, { launchAtLogin: true, updateChannel: "beta" });
		expect(readPreferences(folder)).toMatchObject({
			launchAtLogin: true,
			keepRunningInTray: true,
			updateChannel: "beta",
		});
		fs.writeFileSync(
			path.join(folder, "preferences.json"),
			'{"launchAtLogin":"yes","updateChannel":"nightly"}',
		);
		expect(readPreferences(folder)).toEqual(DEFAULT_PREFERENCES);
		fs.writeFileSync(path.join(folder, "preferences.json"), "not json");
		expect(readPreferences(folder)).toEqual(DEFAULT_PREFERENCES);
	});
});

describe("launch at login", () => {
	it("writes and removes the Linux autostart entry, quoting the path", () => {
		const home = temp();
		const env = { XDG_CONFIG_HOME: path.join(home, "config") };
		const file = linuxAutostartFile(env, home);
		const set = (enabled: boolean, extra: NodeJS.ProcessEnv = {}) =>
			setLaunchAtLogin({
				enabled,
				platform: "linux",
				env: { ...env, ...extra },
				home,
				execPath: "/opt/ytimesy/ytimesy",
				setLoginItemSettings: () => {
					throw new Error("not on Linux");
				},
			});
		set(true, { APPIMAGE: "/home/ada/Apps/ytimesy 1.0.AppImage" });
		expect(fs.readFileSync(file, "utf8")).toContain(
			'Exec="/home/ada/Apps/ytimesy 1.0.AppImage" --hidden',
		);
		set(false);
		expect(fs.existsSync(file)).toBe(false);
		expect(linuxAutostartEntry('/a/"b"/$c')).toContain(
			'Exec="/a/\\"b\\"/\\$c" --hidden',
		);
	});

	it("uses the login item on macOS and Windows, started hidden", () => {
		const calls: unknown[] = [];
		setLaunchAtLogin({
			enabled: true,
			platform: "win32",
			env: {},
			home: "C:\\Users\\ada",
			execPath: "C:\\ytimesy.exe",
			setLoginItemSettings: (settings) => calls.push(settings),
		});
		expect(calls).toEqual([{ openAtLogin: true, args: ["--hidden"] }]);
		expect(startedHidden(["ytimesy.exe", "--hidden"], false)).toBe(true);
		expect(startedHidden(["ytimesy"], true)).toBe(true);
		expect(startedHidden(["ytimesy"], false)).toBe(false);
	});
});

describe("the tray", () => {
	it("says what this computer is doing", () => {
		expect(localChatsStatus(null)).toBe("Local chats are off");
		expect(localChatsStatus(local({ paired: false }))).toBe(
			"Local chats are off",
		);
		expect(localChatsStatus(local())).toBe("Ready for local chats");
		expect(localChatsStatus(local({ running: 2 }))).toBe(
			"Running 2 local chats",
		);
		expect(localChatsStatus(local({ runner: "refused" }))).toBe(
			"Local chats are paused",
		);
	});

	it("offers keep-running only where closing the window would quit", () => {
		const actions = {
			open: () => undefined,
			openComputerSettings: () => undefined,
			setLaunchAtLogin: () => undefined,
			setKeepRunningInTray: () => undefined,
			update: () => undefined,
			quit: () => undefined,
		};
		const labels = (platform: NodeJS.Platform) =>
			trayMenuTemplate(
				{
					local: local(),
					launchAtLogin: false,
					keepRunningInTray: true,
					platform,
					updateLabel: "Check for Updates…",
				},
				actions,
			).map((item) => item.label);
		expect(labels("win32")).toContain("Keep Running When the Window Is Closed");
		expect(labels("darwin")).not.toContain(
			"Keep Running When the Window Is Closed",
		);
		expect(labels("linux")).toContain("Check for Updates…");
		expect(labels("linux").at(-1)).toBe("Quit ytimesy");
	});

	it("asks before quitting only while a local chat runs", () => {
		expect(quitQuestion(local())).toBeNull();
		expect(quitQuestion(null)).toBeNull();
		expect(quitQuestion(local({ running: 1 }))?.message).toBe(
			"A local chat is running on this computer",
		);
	});
});

describe("diagnostics", () => {
	it("has versions and states, never a path, folder, key or URL", () => {
		const input = {
			appVersion: "0.2.0",
			versions: { electron: "45.4.1", chrome: "140", node: "22" },
			platform: "linux",
			osRelease: "6.8",
			arch: "x64",
			locale: "en-US",
			packaged: true,
			uptimeSeconds: 600,
			updateChannel: "stable",
			updateState: "idle",
			local: local({ running: 1 }),
			events: ["offline_shown", "page_crashed"],
			crashes: [{ reason: "oom", exitCode: 133 }],
			keychain: true,
		};
		const report = diagnosticsReport(input);
		expect(report.localChats).toMatchObject({
			folders: 1,
			git: true,
			claudeCode: true,
		});
		const text = diagnosticsText(input);
		expect(text).not.toContain("secret-project");
		expect(text).not.toContain("/home/");
		expect(text).not.toContain("2.1.0");
		expect(text).toContain('"version": "0.2.0"');
		const withMods = diagnosticsReport({
			...input,
			mods: {
				on: 2,
				safeMode: false,
				customize: {
					changedTurns: 3,
					turnsWithLook: 2,
					looks: 5,
					refusals: 1,
					critiqueRounds: 1,
				},
			},
		});
		expect(withMods.mods?.customize).toEqual({
			changedTurns: 3,
			turnsWithLook: 2,
			looks: 5,
			refusals: 1,
			critiqueRounds: 1,
		});
	});
});

describe("requirements", () => {
	it("reads git's version, and null when there is no git", async () => {
		expect(await gitVersion()).toMatch(/^\d+\.\d+/);
		expect(await gitVersion({ PATH: "/nonexistent" })).toBeNull();
		const fake = ((
			_file: string,
			_args: string[],
			_options: unknown,
			done: (error: Error | null, stdout: string) => void,
		) =>
			done(
				null,
				"git version 2.47.1.windows.2\n",
			)) as unknown as typeof execFile;
		expect(await gitVersion({}, fake)).toBe("2.47.1.windows.2");
	});
});
