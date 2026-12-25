import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { writeFileCall } from "../file-calls";
import { journey } from "../harness";
import {
	askCustomize,
	CALM_RECORDER,
	calmClock,
	calmReport,
	openModsSettings,
	pageWindows,
	probeInfo,
	probePicture,
	shot,
	useKeyModelHere,
	waitUntil,
} from "../mods";

const context = inject("e2e");

// While the agent changes the app, nothing in the person's window moves, flashes
// or reloads because of its checks and looks: the right panel, the sidebar and
// Settings keep their state, the window does not change width, the focus stays
// where it is, the chat does not jump, nothing shifts, no mod frame is added,
// removed or reloaded, and no second window appears. The agent's checks and
// pictures (every screen, the narrow width, "without your change") are drawn in
// a hidden probe window (mods/probe-window.ts). The bar is exactly zero changes
// of the window's state, not a cap on how much it moved.

const MANIFEST = JSON.stringify({
	id: "pr-checklist",
	name: "PR checklist",
	version: "1.0.0",
	api: 1,
	description: "Checks before a pull request.",
	capabilities: ["storage"],
	slots: [
		{ type: "panel.tab", id: "list", title: "Checklist", entry: "panel.html" },
	],
});
const PAGE = `<ul><li><label><input type="checkbox"> Tests pass</label></li></ul>`;
const THEME = `:root { --app-accent: #6cc4b8; --app-radius: 8px; --app-gap: 8px; }\n`;

type Step = { tool: { name: string; input: unknown } } | { text: string };
const write = (path: string, content: string): Step => ({
	tool: writeFileCall(path, content),
});
const look = (screens: string[]): Step => ({
	tool: { name: "look", input: { screens } },
});

const ASK = "Make a calm theme and a PR checklist tab";

for (const [name, screens] of [
	["chat", ["chat"]],
	["every screen", ["chat", "sidebar", "right-panel", "settings", "narrow"]],
] as const) {
	test(`a Customize turn that writes three files and looks (${name}) changes nothing the person did not ask to change`, () =>
		journey(
			context,
			`mods-calm-changes-${name.replace(" ", "-")}`,
			async (app) => {
				const steps: Step[] = [
					write("styles/calm.css", THEME),
					write("pr-checklist/mod.json", MANIFEST),
					write("pr-checklist/panel.html", PAGE),
					look([...screens]),
					{ text: "Done." },
				];
				let requests = 0;
				let firstRequestAt = 0;
				app.model.script = (request) => {
					if (!request.tools.includes("look")) return undefined;
					if (!request.allUserText.includes(ASK)) return undefined;
					requests++;
					firstRequestAt ||= Date.now();
					return steps.shift() ?? { text: "Done." };
				};
				await useKeyModelHere(app);
				await openModsSettings(app);
				await app.c.eval(CALM_RECORDER, false);
				await askCustomize(app, ASK);
				await waitUntil(
					() =>
						app.c.eval<boolean>(
							"location.pathname.includes('/thread/')",
							false,
						),
					"the Customize chat to open",
				);
				await waitUntil(async () => requests > 0, "the agent to start", 60_000);
				const chatId =
					(await app.chats()).find((chat) => chat.title?.includes(ASK))?.id ??
					(await app.path()).split("/thread/")[1] ??
					"";
				// The hidden probe window is where the agent's checks and looks are drawn: watched while the turn runs.
				let probesSeen = 0;
				let extraVisible = 0;
				let probeUrl = "";
				let probeShots = 0;
				let lastProbeShot = 0;
				// With E2E_SHOTS set: a frame of the person's window every 400 ms (the evidence strip).
				const stripDir = process.env.E2E_SHOTS;
				let stripFrame = 0;
				const strip = stripDir
					? setInterval(() => {
							const n = stripFrame++;
							void app.c
								.send<{ data: string }>("Page.captureScreenshot", {
									format: "jpeg",
									quality: 60,
								})
								.then(
									(shot) => {
										mkdirSync(stripDir, { recursive: true });
										writeFileSync(
											`${stripDir}/strip-${name.replace(" ", "-")}-${String(n).padStart(3, "0")}.jpg`,
											Buffer.from(shot.data, "base64"),
										);
									},
									() => undefined,
								);
						}, 400)
					: undefined;
				const watching = setInterval(() => {
					void pageWindows(app).then(
						({ visible, probes }) => {
							probesSeen = Math.max(probesSeen, probes.length);
							if (visible > 1) extraVisible++;
							// With E2E_SHOTS set: what the probe window shows (the pictures the agent gets are made from it).
							const target = probes[0];
							if (target) probeUrl ||= target.url;
							if (
								stripDir &&
								target &&
								probeShots < 4 &&
								Date.now() - lastProbeShot > 2500
							) {
								probeShots++;
								lastProbeShot = Date.now();
								const n = probeShots;
								void probeInfo(app, target.targetId).then((info) =>
									writeFileSync(
										`${stripDir}/probe-info-${name.replace(" ", "-")}-${n}.json`,
										info,
									),
								);
								void probePicture(app, target.targetId).then(
									(data) => {
										writeFileSync(
											`${stripDir}/probe-${name.replace(" ", "-")}-${n}.jpg`,
											Buffer.from(data, "base64"),
										);
									},
									() => undefined,
								);
							}
						},
						() => undefined,
					);
				}, 100);
				try {
					await app.waitForState(chatId, "idle", 150_000);
				} finally {
					clearInterval(watching);
					clearInterval(strip);
				}
				await delay(1200);
				// Everything from the agent's first step on: its checks and looks run in that time.
				const report = await calmReport(
					app,
					await calmClock(app, firstRequestAt),
				);
				const dir = process.env.E2E_SHOTS;
				if (dir) {
					mkdirSync(dir, { recursive: true });
					writeFileSync(
						`${dir}/timeline-${name.replace(" ", "-")}-${Date.now()}.json`,
						JSON.stringify(report, null, 1),
					);
				}
				await shot(app, `calm-end-${name.replace(" ", "-")}`);
				const { samples: _s, shifts: _h, ...numbers } = report;
				console.error(`[calm] ${name}: ${JSON.stringify(numbers)}`);
				// The person's window is not touched at all: its state never changes (so these hold on any machine, whatever its speed),
				// and the agent's pictures were drawn somewhere else.
				// The probe shows the same thread the turn runs in (so the composer and controls it checks are the person's).
				expect(
					new URL(probeUrl || "http://none/").pathname,
					"the probe window's route is the visible thread's",
				).toBe(await app.path());
				expect(
					probesSeen,
					"the checks and looks were drawn in a hidden window",
				).toBeGreaterThan(0);
				expect(extraVisible, "a second app window appeared").toBe(0);
				expect(report.widthChanges, "the window's width changed").toBe(0);
				expect(report.sidebarChanges, "the sidebar opened or closed").toBe(0);
				expect(report.panelChanges, "the right panel opened or closed").toBe(0);
				expect(report.settingsChanges, "Settings opened or closed").toBe(0);
				expect(report.focusChanges, "the focus moved").toBe(0);
				expect(report.scrollJumps, "the chat jumped").toBe(0);
				// A mod's background frame (no slot, nothing drawn) may restart when its files change; a frame the person can see never is added, removed or reloaded.
				expect(
					report.frames.filter((frame) => frame.visible || frame.slot),
					"a visible mod frame was added, removed or reloaded",
				).toEqual([]);
				expect(report.shiftSum, "layout shift").toBeLessThan(0.02);
			},
		));
}
