import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** Cross-platform wiring that only shows on Windows or Linux, kept honest by reading the sources. */
const SOURCE = path.dirname(fileURLToPath(import.meta.url));
const read = (file: string) => fs.readFileSync(path.join(SOURCE, file), "utf8");
const builder = fs.readFileSync(
	path.join(SOURCE, "..", "electron-builder.yml"),
	"utf8",
);

it("gives Windows the same app id as the installer (notifications, taskbar)", () => {
	const appId = /^appId:\s*(\S+)/m.exec(builder)?.[1];
	expect(appId).toBeTruthy();
	expect(read("main.ts")).toContain(`app.setAppUserModelId("${appId}")`);
});

it("registers the ytimesy:// scheme in the installers, not only at run time", () => {
	expect(builder).toMatch(/protocols:[\s\S]*schemes:\s*\[ytimesy\]/);
	// Windows and Linux hand a link to the running app as an argument.
	expect(read("main.ts")).toMatch(/app\.on\("second-instance"/);
});

it("names the Linux desktop entry so the link handler finds the app", () => {
	expect(
		fs.readFileSync(path.join(SOURCE, "..", "package.json"), "utf8"),
	).toContain('"desktopName": "ytimesy.desktop"');
});
