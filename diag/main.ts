import { app } from "electron";
import { createComputerController } from "../packages/desktop/src/computer/controller.ts";
import { guideWorkArea, openGuideWindow, settingsWindow } from "../packages/desktop/src/computer/guide-window.ts";
import { createPermissionGuide } from "../packages/desktop/src/computer/permission-guide.ts";
import { execFile } from "node:child_process";
import path from "node:path";
const say = (...a: unknown[]) => console.log("DIAG", new Date().toISOString().slice(11, 23), ...a);
app.on("window-all-closed", () => undefined);
void app.whenReady().then(async () => {
	const guide = createPermissionGuide({
		open: (size) => { say("open"); const v = openGuideWindow({ size, helperApp: c.helperApp ?? "", onClose: () => guide.end() });
			let at = ""; return { ...v, place(b) { const n = JSON.stringify(b); if (n !== at) { at = n; say("place", n); } v.place(b); }, say(p, s) { say("step", p, s); v.say(p, s); }, close() { say("close"); v.close(); } }; },
		settingsWindow, workArea: guideWorkArea,
		permissions: async (p) => { const r = await c.permissionsFor(p); say("permissions", p, JSON.stringify(r), c.status().problem); return r; },
		openPane: (p) => { say("pane", p); c.openPane(p); }, done: () => undefined,
		wait: (ms) => new Promise((r) => setTimeout(r, ms)),
	});
	const c = createComputerController({ platform: "darwin", packaged: false, resourcesPath: undefined,
		sourceDir: path.resolve(process.env.GITHUB_WORKSPACE ?? ".", "packages/desktop"), userData: "/tmp/diag-data",
		getEnabled: () => true, setEnabled: () => undefined, confirm: async () => "once", push: () => undefined,
		openExternal: (url) => { execFile("/usr/bin/open", [url]); } } as never);
	say("helper", c.helperApp);
	await guide.guide("accessibility");
	say("finished", JSON.stringify(await c.permissionsFor("screen")));
	await c.shutdown(); app.quit();
});
