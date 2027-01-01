import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
	claudeAutoUpdateFirstCheck,
	devAddFolder,
	devClaudeNeedsOrigin,
	devCliRegistry,
	devComputerAnswers,
	devFakeUpdate,
	devGrokClock,
	devHoldSends,
	devMemoryLoad,
	devMockKeychain,
	devOpenExternal,
	devPickChatFolder,
	devSessionCookie,
	devSoftwareGl,
	devVirtualDisplay,
	localModelBaseUrl,
	suppressNativeDialogs,
	xaiBackendFetch,
} from "./dev-hooks.ts";
import { edgeAllowed } from "./navigation.ts";

const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => fs.readFileSync(path.join(SOURCE, file), "utf8");

it("honours the development session cookie and folder only in an unpackaged app", () => {
	const env = {
		YTIMESY_DEV_SESSION_COOKIE: "cookie",
		YTIMESY_DEV_ADD_FOLDER: "/tmp/project",
	};
	expect(devSessionCookie({ packaged: true, env })).toBeUndefined();
	expect(devAddFolder({ packaged: true, env })).toBeUndefined();
	expect(devSessionCookie({ packaged: false, env })).toBe("cookie");
	expect(devAddFolder({ packaged: false, env })).toBe("/tmp/project");
	expect(devSessionCookie({ packaged: false, env: {} })).toBeUndefined();
});

it("answers the chat-folder dialog from a file only in an unpackaged app", () => {
	const file = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "pick-")),
		"folder.txt",
	);
	const env = { YTIMESY_DEV_PICK_FOLDER_FILE: file };
	expect(devPickChatFolder({ packaged: true, env })).toBeUndefined();
	expect(devPickChatFolder({ packaged: false, env: {} })).toBeUndefined();
	const pick = devPickChatFolder({ packaged: false, env });
	expect(pick?.()).toBeUndefined();
	fs.writeFileSync(file, "/tmp/one\nignored\n");
	expect(pick?.()).toBe("/tmp/one");
	fs.writeFileSync(file, "/tmp/two\n");
	expect(pick?.()).toBe("/tmp/two");
});

it("holds the page's sends from the runner only while a file exists, only in an unpackaged app", () => {
	const file = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "hold-")),
		"hold-sends",
	);
	const env = { YTIMESY_DEV_HOLD_SENDS_FILE: file };
	expect(devHoldSends({ packaged: true, env })).toBeUndefined();
	expect(devHoldSends({ packaged: false, env: {} })).toBeUndefined();
	const hold = devHoldSends({ packaged: false, env });
	expect(hold?.()).toBe(false);
	fs.writeFileSync(file, "");
	expect(hold?.()).toBe(true);
	fs.rmSync(file);
	expect(hold?.()).toBe(false);
});

it("stands in for this computer's memory only while a file exists, only in an unpackaged app", () => {
	const file = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "memory-")),
		"memory",
	);
	const env = { YTIMESY_DEV_MEMORY_LOAD_FILE: file };
	expect(devMemoryLoad({ packaged: true, env })).toBeUndefined();
	expect(devMemoryLoad({ packaged: false, env: {} })).toBeUndefined();
	const read = devMemoryLoad({ packaged: false, env });
	expect(read?.()).toBeNull();
	fs.writeFileSync(file, '{"level":"warning"}');
	expect(read?.()).toEqual({ level: "warning" });
});

it("reads the development variables nowhere but dev-hooks.ts", () => {
	const files = [
		"main.ts",
		"preload.ts",
		"local/host.ts",
		"local/cli-tools/manager.ts",
		"local/cli-tools/latest.ts",
		"local/cli-tools/detect.ts",
		"local/cli-tools/update.ts",
		"local/cli-tools/ipc.ts",
		"local/runner-worker.ts",
		"local/worker.ts",
	];
	for (const file of files)
		expect(read(file), `${file} reads a YTIMESY_DEV_ variable`).not.toMatch(
			/YTIMESY_DEV_/,
		);
});

it("never turns on remote debugging or inspection in the app's own code", () => {
	for (const file of ["main.ts", "local/host.ts", "dev-hooks.ts"])
		expect(read(file)).not.toMatch(
			/remote-debugging|--inspect|enableNodeCliInspect|inspector\.open/,
		);
});

it("sends model traffic (with the user's keys) only to this computer's own proxy", () => {
	expect(localModelBaseUrl({})).toBeUndefined();
	const local = localModelBaseUrl({
		YTIMESY_LOCAL_MODEL_BASE_URL: "http://127.0.0.1:4010/v1",
	});
	expect(local?.anthropic).toBe("http://127.0.0.1:4010/v1");
	expect(
		localModelBaseUrl({
			YTIMESY_LOCAL_MODEL_BASE_URL: "http://localhost:4010",
		}),
	).toBeDefined();
	for (const hostile of [
		"https://evil.example/v1",
		"http://10.0.0.5:4010",
		"http://127.0.0.1.evil.example/v1",
		"http://localhost.evil.example",
		"file:///etc/passwd",
		"not a url",
	])
		expect(
			localModelBaseUrl({ YTIMESY_LOCAL_MODEL_BASE_URL: hostile }),
			hostile,
		).toBeUndefined();
});

it("pairs only with ytimesy's own edge, and with this computer only when the app itself is local", () => {
	const site = "https://ytimesy.com";
	expect(edgeAllowed("https://edge.ytimesy.com", site, true)).toBe(true);
	expect(edgeAllowed("https://ytimesy.com", site, true)).toBe(true);
	expect(edgeAllowed("https://ytimesy.com.evil.example", site, true)).toBe(
		false,
	);
	expect(edgeAllowed("https://evil.example", site, true)).toBe(false);
	expect(edgeAllowed("http://edge.ytimesy.com", site, true)).toBe(false);
	// A server on this computer could otherwise be paired by a page of the real
	// site and then hand the runner commands.
	expect(edgeAllowed("http://localhost:8787", site, true)).toBe(false);
	expect(edgeAllowed("http://127.0.0.1:8787", site, true)).toBe(false);
	expect(
		edgeAllowed("http://127.0.0.1:8787", "http://localhost:3000", true),
	).toBe(true);
	expect(edgeAllowed("http://127.0.0.1:8787", site, false)).toBe(true);
});

it("uses the mock keychain only in an unpackaged app that asks for it", () => {
	const env = { YTIMESY_DEV_MOCK_KEYCHAIN: "1" };
	expect(devMockKeychain({ packaged: true, env })).toBe(false);
	expect(devMockKeychain({ packaged: false, env })).toBe(true);
	expect(devMockKeychain({ packaged: false, env: {} })).toBe(false);
});

it("fakes an update without a feed only in an unpackaged app that asks for it", () => {
	const env = {
		YTIMESY_DEV_UPDATE_READY: "9.9.9",
		YTIMESY_DEV_UPDATE_CURRENT_VERSION: "0.0.1",
		YTIMESY_DEV_UPDATE_LOG: "/tmp/ytimesy-update-calls.log",
	};
	expect(devFakeUpdate({ packaged: true, env })).toBeUndefined();
	expect(devFakeUpdate({ packaged: false, env: {} })).toBeUndefined();
	expect(devFakeUpdate({ packaged: false, env })).toMatchObject({
		version: "9.9.9",
		currentVersion: "0.0.1",
	});
});

it("a fake update downloads on the first check and records how it was installed", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-update-"));
	const log = path.join(dir, "calls.log");
	const fake = devFakeUpdate({
		packaged: false,
		env: { YTIMESY_DEV_UPDATE_READY: "9.9.9", YTIMESY_DEV_UPDATE_LOG: log },
	});
	if (!fake) throw new Error("expected a fake update");
	const events: string[] = [];
	fake.updater.on("update-downloaded", (info) =>
		events.push(`downloaded ${info.version}`),
	);
	void fake.updater.checkForUpdates();
	expect(events).toEqual(["downloaded 9.9.9"]);
	fake.updater.quitAndInstall(false, true);
	const lines = fs.readFileSync(log, "utf8").trim().split("\n");
	expect(JSON.parse(lines[lines.length - 1] as string)).toEqual({
		call: "quitAndInstall",
		isSilent: false,
		isForceRunAfter: true,
	});
});

it("a fake update can pretend a local chat is running while a file exists", () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-update-"));
	const busyFile = path.join(dir, "busy");
	const fake = devFakeUpdate({
		packaged: false,
		env: {
			YTIMESY_DEV_UPDATE_READY: "9.9.9",
			YTIMESY_DEV_UPDATE_BUSY_FILE: busyFile,
		},
	});
	expect(fake?.busy()).toBe(false);
	fs.writeFileSync(busyFile, "");
	expect(fake?.busy()).toBe(true);
});

it("reads the CLI registry from this computer only, and never in an installed app", () => {
	const env = { YTIMESY_DEV_CLI_REGISTRY: "http://127.0.0.1:4555/" };
	expect(devCliRegistry({ packaged: true, env })).toBeUndefined();
	expect(devCliRegistry({ packaged: false, env })).toBe(
		"http://127.0.0.1:4555",
	);
	expect(devCliRegistry({ packaged: false, env: {} })).toBeUndefined();
	for (const hostile of [
		"https://registry.npmjs.org",
		"http://evil.example:4555",
		"http://127.0.0.1.evil.example",
		"file:///etc/passwd",
		"not a url",
	])
		expect(
			devCliRegistry({
				packaged: false,
				env: { YTIMESY_DEV_CLI_REGISTRY: hostile },
			}),
		).toBeUndefined();
});

it("the served list of model needs comes from another place only in development, on this computer", () => {
	const at = (packaged: boolean, value: string) =>
		devClaudeNeedsOrigin({
			packaged,
			env: { YTIMESY_DEV_CLAUDE_NEEDS_ORIGIN: value },
		});
	expect(at(false, "http://127.0.0.1:4555/")).toBe("http://127.0.0.1:4555");
	expect(at(true, "http://127.0.0.1:4555/")).toBeUndefined();
	expect(at(false, "https://evil.example")).toBeUndefined();
});

it("an unpackaged run leaves the developer's own Claude Code alone unless asked", () => {
	const first = (packaged: boolean, env: Record<string, string>) =>
		claudeAutoUpdateFirstCheck({ packaged, env }, 60_000);
	expect(first(true, {})).toBe(60_000);
	expect(first(true, { YTIMESY_DEV_CLAUDE_AUTO_UPDATE_MS: "5" })).toBe(60_000);
	expect(first(false, {})).toBeNull();
	expect(first(false, { YTIMESY_DEV_CLAUDE_AUTO_UPDATE_MS: "5" })).toBe(5);
});

describe("devVirtualDisplay", () => {
	it("shows a hidden run's windows on a display nobody sees, never in a packaged build", () => {
		const env = { YTIMESY_DEV_VIRTUAL_DISPLAY: "1" };
		expect(devVirtualDisplay({ packaged: false, env })).toBe(true);
		expect(devVirtualDisplay({ packaged: false, env: {} })).toBe(false);
		expect(devVirtualDisplay({ packaged: true, env })).toBe(false);
	});
	it("is on where the journeys run under xvfb", () => {
		const workflow = fs.readFileSync(
			path.join(
				import.meta.dirname,
				"../../../.github/workflows/e2e-linux.yml",
			),
			"utf8",
		);
		expect(workflow).toContain('YTIMESY_DEV_VIRTUAL_DISPLAY: "1"');
	});
});

describe("suppressNativeDialogs", () => {
	const make = () => ({}) as Record<string, any>;
	it("replaces every native dialog in a hidden run, answering cancel", async () => {
		const dialog = make();
		expect(
			suppressNativeDialogs(dialog, {
				packaged: false,
				env: { YTIMESY_DEV_HIDE_WINDOW: "1" },
			}),
		).toBe(true);
		expect(
			await dialog.showMessageBox({ buttons: ["Save", "Cancel"], cancelId: 1 }),
		).toEqual({ response: 1, checkboxChecked: false });
		expect(dialog.showMessageBoxSync({ buttons: ["A", "B", "C"] })).toBe(2);
		expect(await dialog.showOpenDialog({})).toEqual({
			canceled: true,
			filePaths: [],
		});
	});
	it("does nothing in a visible run or a packaged build", () => {
		const dialog = make();
		expect(suppressNativeDialogs(dialog, { packaged: false, env: {} })).toBe(
			false,
		);
		expect(
			suppressNativeDialogs(dialog, {
				packaged: true,
				env: { YTIMESY_DEV_HIDE_WINDOW: "1" },
			}),
		).toBe(false);
		expect(Object.keys(dialog)).toHaveLength(0);
	});
});

describe("the computer use proof hooks", () => {
	const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "yt-devhook-"));

	it("logs each approval question and the answer given, only in an unpackaged run", () => {
		const log = path.join(dir(), "asked.jsonl");
		const env = {
			YTIMESY_DEV_COMPUTER_ANSWERS: "deny,chat",
			YTIMESY_DEV_COMPUTER_LOG: log,
		};
		const answer = devComputerAnswers({ packaged: false, env });
		const request = {
			app: "Notes",
			tier: "normal" as const,
			remote: false,
			action: "read",
		};
		expect(answer?.(request)).toBe("deny");
		expect(answer?.({ ...request, remote: true })).toBe("chat");
		expect(answer?.(request)).toBe("deny");
		const lines = fs
			.readFileSync(log, "utf8")
			.split("\n")
			.filter(Boolean)
			.map((line) => JSON.parse(line));
		expect(lines).toEqual([
			{ ...request, answer: "deny" },
			{ ...request, remote: true, answer: "chat" },
			{ ...request, answer: "deny" },
		]);
		expect(devComputerAnswers({ packaged: true, env })).toBeUndefined();
	});

	it("answers after a delay when asked to, so a call stays in flight while the banner is shown", async () => {
		const answer = devComputerAnswers({
			packaged: false,
			env: {
				YTIMESY_DEV_COMPUTER_ANSWERS: "once",
				YTIMESY_DEV_COMPUTER_DELAY_MS: "40",
			},
		});
		const started = Date.now();
		const pending = answer?.();
		expect(pending).toBeInstanceOf(Promise);
		expect(await pending).toBe("once");
		expect(Date.now() - started).toBeGreaterThanOrEqual(35);
		const quick = devComputerAnswers({
			packaged: false,
			env: { YTIMESY_DEV_COMPUTER_ANSWERS: "once" },
		});
		expect(quick?.()).toBe("once");
	});

	it("writes the address instead of opening it, only in an unpackaged run", () => {
		const log = path.join(dir(), "opened.txt");
		const env = { YTIMESY_DEV_OPEN_LOG: log };
		const open = devOpenExternal({ packaged: false, env });
		open?.("x-apple.systempreferences:com.apple.preference.security");
		open?.("https://example.com/");
		expect(fs.readFileSync(log, "utf8").split("\n").filter(Boolean)).toEqual([
			"x-apple.systempreferences:com.apple.preference.security",
			"https://example.com/",
		]);
		const refuse = path.join(dir(), "refuse");
		const failing = devOpenExternal({
			packaged: false,
			env: { ...env, YTIMESY_DEV_OPEN_FAIL: refuse },
		});
		expect(() => failing?.("https://example.com/ok")).not.toThrow();
		fs.writeFileSync(refuse, "");
		expect(() => failing?.("https://example.com/refused")).toThrow();
		expect(fs.readFileSync(log, "utf8")).toContain(
			"https://example.com/refused",
		);
		expect(devOpenExternal({ packaged: true, env })).toBeUndefined();
		expect(devOpenExternal({ packaged: false, env: {} })).toBeUndefined();
	});
});

it("a fake update can hide the version until a file exists, fail the first checks and take a wake from a file", async () => {
	const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fake-update-"));
	const available = path.join(dir, "published");
	const log = path.join(dir, "calls.log");
	const fake = devFakeUpdate({
		packaged: false,
		env: {
			YTIMESY_DEV_UPDATE_READY: "9.9.9",
			YTIMESY_DEV_UPDATE_LOG: log,
			YTIMESY_DEV_UPDATE_AVAILABLE_FILE: available,
			YTIMESY_DEV_UPDATE_FAIL_CHECKS: "1",
			YTIMESY_DEV_UPDATE_POLL_MS: "5000",
		},
	});
	if (!fake) throw new Error("expected a fake update");
	const events: string[] = [];
	for (const name of [
		"error",
		"update-not-available",
		"update-downloaded",
	] as const)
		fake.updater.on(name, () => events.push(name));
	await fake.updater.checkForUpdates();
	await fake.updater.checkForUpdates();
	fs.writeFileSync(available, "");
	await fake.updater.checkForUpdates();
	expect(events).toEqual([
		"error",
		"update-not-available",
		"update-downloaded",
	]);
	expect(fake.checkEveryMs).toBe(5000);
	expect(
		fs
			.readFileSync(log, "utf8")
			.split("\n")
			.filter((line) => line.includes('"check"')),
	).toHaveLength(3);
});

it("software WebGL is for a driven run only, never an installed build", () => {
	const env = { YTIMESY_DEV_SOFTWARE_GL: "1" };
	expect(devSoftwareGl({ packaged: true, env })).toBe(false);
	expect(devSoftwareGl({ packaged: false, env })).toBe(true);
	expect(devSoftwareGl({ packaged: false, env: {} })).toBe(false);
});

it("moves the Grok sign-in's clock by days only in an unpackaged app", () => {
	const file = path.join(
		fs.mkdtempSync(path.join(os.tmpdir(), "days-")),
		"days",
	);
	const env = { YTIMESY_DEV_GROK_DAYS_FILE: file };
	expect(devGrokClock({ packaged: true, env })).toBeUndefined();
	expect(devGrokClock({ packaged: false, env: {} })).toBeUndefined();
	const clock = devGrokClock({ packaged: false, env });
	// `+ 0`: a millisecond between the two reads rounds to -0, which is not 0 to `toBe`.
	const ahead = () =>
		Math.round(((clock?.now() ?? 0) - Date.now()) / 86_400_000) + 0;
	expect(ahead()).toBe(0);
	fs.writeFileSync(file, "4");
	expect(ahead()).toBe(4);
});

it("sends xAI's API and its sign-in to the development backend, nothing else", async () => {
	const asked: string[] = [];
	const fetcher = xaiBackendFetch("http://127.0.0.1:1/xai", (async (
		url: string,
	) => {
		asked.push(url);
		return new Response();
	}) as unknown as typeof fetch);
	await fetcher("https://api.x.ai/v1/models");
	await fetcher("https://auth.x.ai/oauth2/token");
	await fetcher("https://example.com/v1");
	expect(asked).toEqual([
		"http://127.0.0.1:1/xai/models",
		"http://127.0.0.1:1/xai/oauth2/token",
		"https://example.com/v1",
	]);
});
