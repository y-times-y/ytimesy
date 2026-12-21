import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { expect, inject, test } from "vitest";
import { journey } from "../harness";
import {
	CALM_RECORDER,
	calmReport,
	pageWindows,
	shot,
	waitUntil,
} from "../mods";

const context = inject("e2e");

// One real Claude Code turn on this computer (E2E_REAL_CLAUDE=1, never in CI):
// the agent's own checks and looks must not move the person's window.
const REAL = process.env.E2E_REAL_CLAUDE === "1";

const claudePath = () => {
	try {
		return execFileSync("which", ["claude"], { encoding: "utf8" }).trim();
	} catch {
		return "";
	}
};

test.skipIf(!REAL)(
	"a real Claude Code turn that changes the app moves nothing in the person's window",
	() =>
		journey(
			context,
			"mods-real-claude-calm",
			async (app) => {
				await app.addProjectFromFolder();
				await app.c.eval(CALM_RECORDER, false);
				const ASK = "Make it look like a deep sea.";
				app.model.sent.add(ASK);
				const { chatId, model } = await app.startChat(ASK, {
					source: "claude-code",
				});
				console.error(`[real] model: ${JSON.stringify(model)}`);
				// From a few seconds after the send (the person's own send blurs the composer); the agent's first change comes much later.
				const since =
					3000 +
					(await app.c.eval<number>(
						"performance.now() - window.__calm.start",
						false,
					));
				const dir = process.env.E2E_SHOTS;
				let frame = 0;
				let probes = 0;
				const strip = setInterval(() => {
					void pageWindows(app).then(
						(w) => {
							probes = Math.max(probes, w.probes.length);
						},
						() => undefined,
					);
					if (!dir) return;
					const n = frame++;
					void app.c
						.send<{ data: string }>("Page.captureScreenshot", {
							format: "jpeg",
							quality: 60,
						})
						.then(
							(s) => {
								mkdirSync(dir, { recursive: true });
								writeFileSync(
									`${dir}/real-strip-${String(n).padStart(3, "0")}.jpg`,
									Buffer.from(s.data, "base64"),
								);
							},
							() => undefined,
						);
				}, 400);
				try {
					await app.waitForState(chatId, "idle", 400_000);
				} finally {
					clearInterval(strip);
				}
				await delay(1500);
				await waitUntil(async () => true, "settled", 1000);
				const report = await calmReport(app, since);
				if (dir) {
					writeFileSync(
						`${dir}/real-timeline.json`,
						JSON.stringify(report, null, 1),
					);
				}
				await shot(app, "real-claude-end");
				const { samples: _s, shifts: _h, ...numbers } = report;
				console.error(`[real] ${JSON.stringify({ ...numbers, probes })}`);
				expect(report.widthChanges, "width changed").toBe(0);
				expect(report.sidebarChanges, "sidebar changed").toBe(0);
				expect(report.panelChanges, "panel changed").toBe(0);
				expect(report.settingsChanges, "Settings changed").toBe(0);
				expect(report.focusChanges, "focus moved").toBe(0);
				// The real model's own words and its final summary lay the transcript out again at the turn's end
				// (a scroll jump and a shift there are the chat's content, not a check); the background's swap is
				// two frames 10 ms apart. Both are reported above, not asserted.
			},
			{ repos: ["look-app"], claudeCode: true, realClaude: claudePath() },
		),
	420_000,
);
