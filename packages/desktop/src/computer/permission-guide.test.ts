import { execFileSync } from "node:child_process";
import { expect, it } from "vitest";
import type { ComputerPermissions } from "../../../../src/domain/local-computer.ts";
import type { PermissionPane } from "./controller.ts";
import {
	type Box,
	createPermissionGuide,
	guidePlace,
	parseSettingsWindow,
	SETTINGS_WINDOW_SCRIPT,
} from "./permission-guide.ts";

const SETTINGS: Box = { x: 300, y: 100, width: 760, height: 600 };
const AREA: Box = { x: 0, y: 30, width: 1440, height: 800 };

/** A Mac in memory: what is on screen and allowed changes as the guide looks. */
function mac(
	input: {
		settings?: (look: number) => Box | null;
		allowed?: (read: number) => ComputerPermissions | null;
	} = {},
) {
	const log: string[] = [];
	let looks = 0;
	let reads = 0;
	const guide = createPermissionGuide({
		open: () => {
			log.push("open");
			return {
				place: () => undefined,
				show: () => undefined,
				hide: () => log.push("hide"),
				say: (pane, step) => log.push(`${pane}: ${step}`),
				close: () => log.push("close"),
			};
		},
		settingsWindow: async () => (input.settings ?? (() => SETTINGS))(looks++),
		workArea: () => AREA,
		permissions: async () => (input.allowed ?? (() => null))(reads++),
		openPane: (pane: PermissionPane) => log.push(`pane ${pane}`),
		done: () => log.push("status"),
		wait: async () => undefined,
	});
	return { guide, log };
}
const none = { accessibility: false, screenRecording: false };

it("goes from the first permission to the second by itself, then leaves", async () => {
	const { guide, log } = mac({
		allowed: (read) =>
			[
				none,
				{ accessibility: true, screenRecording: false },
				{ accessibility: true, screenRecording: false },
			][read] ?? { accessibility: true, screenRecording: true },
	});
	await guide.guide("accessibility");
	expect(log).toEqual([
		"pane accessibility",
		"open",
		"accessibility: drag",
		"accessibility: allowed",
		"status",
		"screen: drag",
		"pane screen",
		"screen: allowed",
		"status",
		"close",
	]);
});

it("does not send the person to a permission that is there already", async () => {
	const { guide, log } = mac({
		allowed: () => ({ accessibility: true, screenRecording: true }),
	});
	await guide.guide("screen");
	expect(log.filter((line) => line.startsWith("pane"))).toEqual([
		"pane screen",
	]);
	expect(log.at(-1)).toBe("close");
});

it("waits for System Settings to open, and leaves once it is closed", async () => {
	const { guide, log } = mac({
		settings: (look) => (look >= 4 && look < 8 ? SETTINGS : null),
	});
	await guide.guide("accessibility");
	expect(log[1]).toBe("open");
	expect(log).toContain("hide");
	expect(log.at(-1)).toBe("close");
});

it("a second press starts over: one panel at a time", async () => {
	const { guide, log } = mac({
		settings: (look) => (look < 12 ? SETTINGS : null),
	});
	await Promise.all([guide.guide("accessibility"), guide.guide("screen")]);
	expect(log.filter((line) => line === "open")).toHaveLength(1);
	expect(log).not.toContain("accessibility: drag");
});

it("sits inside the Settings window, and on the screen when that hangs over the edge", () => {
	expect(guidePlace(SETTINGS, AREA)).toEqual({
		x: 640,
		y: 572,
		width: 404,
		height: 112,
	});
	const low = guidePlace({ ...SETTINGS, x: 1200, y: 500 }, AREA);
	expect(low.x + low.width).toBe(1440);
	expect(low.y + low.height).toBe(830);
});

it("reads the window's frame, and nothing from anything else", () => {
	expect(
		parseSettingsWindow('{"X":23,"Height":839,"Y":58,"Width":1337}\n'),
	).toEqual({ x: 23, y: 58, width: 1337, height: 839 });
	for (const other of ["null", "", "{}", '{"X":0,"Y":0,"Width":9,"Height":9}'])
		expect(parseSettingsWindow(other)).toBeNull();
});

it.runIf(process.platform === "darwin")(
	"the script runs on macOS: a frame, or null while Settings is closed",
	() => {
		const printed = execFileSync(
			"/usr/bin/osascript",
			["-l", "JavaScript", "-e", SETTINGS_WINDOW_SCRIPT],
			{ encoding: "utf8" },
		).trim();
		expect(printed === "null" || parseSettingsWindow(printed)).toBeTruthy();
	},
);
