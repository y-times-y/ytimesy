import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
	CliToolsState,
	CliUpdateProgress,
	CliUpdateResult,
} from "#/domain/cli-tools";
import CliToolsSection from "./cli-tools-section";
import {
	claudeCodeVersionOf,
	cliToolsSnapshot,
	dismissCliResult,
	resetCliToolsForTests,
	setCliAutoUpdate,
	subscribeCliTools,
	updateCliTool,
} from "./cli-tools-store";

const state = (version: string): CliToolsState => ({
	registry: "ok",
	checkedAt: 1,
	tools: [
		{
			id: "claude",
			installed: true,
			version,
			method: "native",
			latest: "2.1.337",
			status: version === "2.1.337" ? "up-to-date" : "update-available",
			canUpdate: true,
			command: "claude update",
		},
	],
});

function fakeBridge(initial: CliToolsState) {
	let current = initial;
	const stateListeners = new Set<(s: CliToolsState) => void>();
	const progressListeners = new Set<(p: CliUpdateProgress) => void>();
	const cliTools = {
		status: vi.fn(async () => current),
		refresh: vi.fn(async () => current),
		update: vi.fn(async (): Promise<CliUpdateResult> => {
			for (const listener of progressListeners)
				listener({ id: "claude", line: "Downloading" });
			current = state("2.1.337");
			for (const listener of stateListeners) listener(current);
			return {
				id: "claude",
				ok: true,
				version: "2.1.337",
				message: "Updated to 2.1.337.",
			};
		}),
		onState: (listener: (s: CliToolsState) => void) => {
			stateListeners.add(listener);
			return () => stateListeners.delete(listener);
		},
		onProgress: (listener: (p: CliUpdateProgress) => void) => {
			progressListeners.add(listener);
			return () => progressListeners.delete(listener);
		},
	};
	vi.stubGlobal("window", {
		ytimesyDesktop: { version: 1, local: { cliTools } },
	});
	return cliTools;
}

beforeEach(() => resetCliToolsForTests());
afterEach(() => {
	resetCliToolsForTests();
	vi.unstubAllGlobals();
});

const signedOut = { providers: [] };

it("reserves its rows from the first paint and claims nothing before the app answers", () => {
	const html = renderToStaticMarkup(<CliToolsSection computer={signedOut} />);
	expect(html).toContain(
		"ChatGPT and Grok threads run in ytimesy itself, so only Claude Code needs updating.",
	);
	for (const name of ["Claude Code", "ChatGPT", "Grok"])
		expect(html).toContain(name);
	expect(html.match(/Checking…/g)).toHaveLength(1);
	expect(html).not.toContain("Update available");
	expect(html).not.toMatch(/>Update</);
});

it("an older app: no automatic updates row, and its Codex and Grok states are not shown", async () => {
	const older = {
		...state("2.1.300"),
		tools: [
			...state("2.1.300").tools,
			{ ...state("0.150.0").tools[0], id: "codex", latest: "0.174.0" },
		],
	} as unknown as CliToolsState;
	fakeBridge(older);
	const unsubscribe = subscribeCliTools(() => undefined);
	await vi.waitFor(() => expect(cliToolsSnapshot().state).not.toBeNull());
	expect(claudeCodeVersionOf(cliToolsSnapshot())).toBe("2.1.300");
	const html = renderToStaticMarkup(<CliToolsSection computer={signedOut} />);
	expect(html).not.toContain("data-cli-auto-update");
	expect(html).not.toContain("0.150.0");
	expect(html).not.toContain('data-cli="codex"');
	unsubscribe();
});

it("turns automatic updates off", async () => {
	const setAutoUpdate = vi.fn(async (on: boolean) => ({
		...state("2.1.337"),
		autoUpdate: { on },
	}));
	Object.assign(fakeBridge(state("2.1.337")), { setAutoUpdate });
	expect(
		renderToStaticMarkup(<CliToolsSection computer={signedOut} />),
	).toContain("data-cli-auto-update");
	await setCliAutoUpdate(false);
	expect(setAutoUpdate).toHaveBeenCalledWith(false);
	expect(cliToolsSnapshot().state?.autoUpdate).toEqual({ on: false });
});

it("updates one tool, streams progress, and the version the picker reads moves", async () => {
	const bridge = fakeBridge(state("2.1.300"));
	const seen: (string | null)[] = [];
	const unsubscribe = subscribeCliTools(() => {
		const now = cliToolsSnapshot();
		if (now.line) seen.push(now.line);
	});
	await vi.waitFor(() =>
		expect(claudeCodeVersionOf(cliToolsSnapshot())).toBe("2.1.300"),
	);
	await updateCliTool("claude");
	expect(bridge.update).toHaveBeenCalledWith("claude");
	expect(seen).toContain("Downloading");
	const done = cliToolsSnapshot();
	expect(done.busy).toBeNull();
	expect(done.result).toMatchObject({ ok: true, version: "2.1.337" });
	expect(claudeCodeVersionOf(done)).toBe("2.1.337");
	unsubscribe();
});

it("shows a failure, and ignores a second click while one update runs", async () => {
	const bridge = fakeBridge(state("2.1.300"));
	let release = () => {};
	bridge.update.mockImplementation(
		() =>
			new Promise((resolve) => {
				release = () =>
					resolve({
						id: "claude",
						ok: false,
						version: "2.1.300",
						message: "Permission denied.",
						manualCommand: "claude update",
					});
			}),
	);
	const unsubscribe = subscribeCliTools(() => undefined);
	const first = updateCliTool("claude");
	void updateCliTool("claude");
	expect(bridge.update).toHaveBeenCalledTimes(1);
	expect(cliToolsSnapshot().busy).toBe("claude");
	release();
	await first;
	expect(cliToolsSnapshot().result).toMatchObject({
		ok: false,
		message: "Permission denied.",
	});
	dismissCliResult();
	expect(cliToolsSnapshot().result).toBeNull();
	unsubscribe();
});

it("shows nothing when the app declined the question", async () => {
	const bridge = fakeBridge(state("2.1.300"));
	bridge.update.mockResolvedValue({
		id: "claude",
		ok: false,
		cancelled: true,
		version: "2.1.300",
		message: "Update cancelled.",
	});
	const unsubscribe = subscribeCliTools(() => undefined);
	await updateCliTool("claude");
	expect(cliToolsSnapshot().result).toBeNull();
	unsubscribe();
});

it("reads the installed Claude Code version for the picker, null while unknown", () => {
	expect(
		claudeCodeVersionOf({ state: null, busy: null, line: null, result: null }),
	).toBeNull();
	expect(
		claudeCodeVersionOf({
			state: state("2.1.300"),
			busy: null,
			line: null,
			result: null,
		}),
	).toBe("2.1.300");
});
