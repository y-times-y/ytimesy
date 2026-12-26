/**
 * The packaged app opened from a read-only disk image, as from its download
 * window: it offers to move to Applications, moves, and runs from there.
 * Writes to /Applications and presses real buttons, so it runs on a throwaway
 * Mac only (CI=true).
 *
 *   node --import tsx packages/desktop/smoke/move-to-applications.mts <ytimesy.app>
 */
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const INSTALLED = "/Applications/ytimesy.app";
if (process.platform !== "darwin" || process.env.CI !== "true")
	throw new Error("Runs on a throwaway Mac only.");
if (fs.existsSync(INSTALLED)) throw new Error(`${INSTALLED} is already there.`);
const source = path.resolve(process.argv[2] ?? "");

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const run = (file: string, args: string[]) => {
	try {
		return execFileSync(file, args, {
			encoding: "utf8",
			timeout: 60_000,
			stdio: ["ignore", "pipe", "pipe"],
		}).trim();
	} catch (error) {
		return `failed: ${String((error as { stderr?: string }).stderr ?? error).trim()}`;
	}
};
async function until(label: string, test: () => boolean, seconds = 60) {
	const end = Date.now() + seconds * 1000;
	while (Date.now() < end) {
		if (test()) {
			console.log(`ok   ${label}`);
			return;
		}
		await sleep(500);
	}
	throw new Error(`FAIL ${label}`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), "ytimesy-move-"));
const volume = path.join(work, "volume");
/** Main processes of the app, by where they run from. */
const running = (bundle: string) =>
	run("/bin/ps", ["-axo", "command="])
		.split("\n")
		.filter(
			(line) =>
				line.startsWith(`${bundle}/Contents/MacOS/ytimesy`) ||
				line.startsWith(`/private${bundle}/Contents/MacOS/ytimesy`),
		).length;
const buttons = () =>
	run("/usr/bin/osascript", [
		"-e",
		'tell application "System Events" to tell (first process whose name is "ytimesy") to get name of buttons of every window',
	]);
const press = (name: string) =>
	run("/usr/bin/osascript", [
		"-e",
		`tell application "System Events" to tell (first process whose name is "ytimesy") to click button "${name}" of (first window whose name of buttons contains "${name}")`,
	]);
const fromImage = path.join(volume, "ytimesy.app");
const open = () =>
	spawn(path.join(fromImage, "Contents", "MacOS", "ytimesy"), [], {
		stdio: "inherit",
	});
const asked = () => buttons().includes("Move to Applications");
const quitAll = async () => {
	run("/usr/bin/pkill", ["-f", "ytimesy.app/Contents/MacOS/ytimesy"]);
	await until(
		"every copy quit",
		() => running(fromImage) + running(INSTALLED) === 0,
	);
};

const image = path.join(work, "ytimesy.dmg");
console.log(
	run("/usr/bin/hdiutil", ["create", "-quiet", "-srcfolder", source, "-volname", "ytimesy", "-format", "UDRO", image]),
);
const attach = () => {
	fs.mkdirSync(volume, { recursive: true });
	run("/usr/bin/hdiutil", [
		"attach",
		image,
		"-readonly",
		"-nobrowse",
		"-mountpoint",
		volume,
	]);
	if (!fs.existsSync(fromImage)) throw new Error("The disk image did not open.");
};
attach();
try {
	open();
	await until("it offers to move", asked);
	press("Not Now");
	await until("Not Now: the question goes and it keeps running", () => !asked() && running(fromImage) === 1);
	await sleep(5000);
	await quitAll();

	open();
	await sleep(15_000);
	if (asked()) throw new Error("FAIL it asked again after Not Now");
	console.log("ok   it does not ask this version again");
	await quitAll();
	const preferences = path.join(os.homedir(), "Library/Application Support/ytimesy/preferences.json");
	fs.rmSync(preferences);

	open();
	await until("a fresh start offers to move", asked);
	press("Move to Applications");
	await until("the app is in Applications", () => fs.existsSync(path.join(INSTALLED, "Contents", "MacOS", "ytimesy")), 120);
	await until("the moved app runs, the first one quit", () => running(INSTALLED) === 1 && running(fromImage) === 0, 120);
	await sleep(5000);
	if (asked()) throw new Error("FAIL the moved app asks to move");
	console.log("ok   the moved app does not ask");
	await quitAll();

	// The move ejected the image, as macOS does after an install: open it again.
	if (!fs.existsSync(fromImage)) attach();
	open();
	await until("opened from the image again, the installed app opens instead", () => running(INSTALLED) === 1 && running(fromImage) === 0, 120);
	await quitAll();
	console.log("move to Applications: passed");
} catch (error) {
	console.log("buttons on screen:", buttons());
	console.log("running:", { image: running(fromImage), installed: running(INSTALLED) });
	throw error;
} finally {
	run("/usr/bin/pkill", ["-f", "ytimesy.app/Contents/MacOS/ytimesy"]);
	await sleep(1000);
	run("/usr/bin/hdiutil", ["detach", "-force", volume]);
}
process.exit(0);
