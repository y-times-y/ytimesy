// QA: a VISIBLE throwaway app window (ADEMARK_SHOW): chrome, resize, fullscreen, first-run privacy card.
//   node --import tsx scripts/ademark/visible-window.ts --out <stack dir> [--port 19480]
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp, launch, pageTarget } from "./lib";

const out = resolve(process.argv[process.argv.indexOf("--out") + 1]);
const port = 19480;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8")) as {
	origin: string;
	cookie: string;
	modelUrl: string;
};
const profile = join(out, "profile-visible");
rmSync(profile, { recursive: true, force: true });
process.env.ADEMARK_SHOW = "1";
const app = launch({
	profile,
	origin: stack.origin,
	port,
	home: join(out, "home-visible"),
	modelUrl: stack.modelUrl,
});
const shots = join(out, "shots-visible");
mkdirSync(shots, { recursive: true });
const sh = (cmd: string) => {
	try {
		return execFileSync("/bin/sh", ["-c", cmd], { encoding: "utf8" }).trim();
	} catch (e) {
		return `ERR ${(e as Error).message.slice(0, 200)}`;
	}
};
const rect = () =>
	sh(
		`osascript -e 'tell application "System Events" to tell (first process whose unix id is ${app.pid}) to get {position, size} of window 1'`,
	);
const r: Record<string, unknown> = {};
try {
	const t = await pageTarget(port, 90_000);
	const c = await Cdp.connect(t.webSocketDebuggerUrl);
	await c.send("Network.enable");
	await c.send("Network.setCookie", {
		name: "better-auth.session_token",
		value: stack.cookie,
		url: stack.origin,
		httpOnly: true,
		expires: Math.floor(Date.now() / 1000) + 86400,
	});
	await c.send("Page.enable");
	await c.send("Fetch.enable", {
		patterns: [{ urlPattern: "*api/github/repositories*" }],
	});
	c.on("Fetch.requestPaused", (p) => {
		void c.send("Fetch.fulfillRequest", {
			requestId: p.requestId,
			responseCode: 200,
			responseHeaders: [{ name: "content-type", value: "application/json" }],
			body: Buffer.from(
				JSON.stringify({
					repositories: [
						{
							id: 1,
							fullName: "qa/repo",
							name: "repo",
							owner: "qa",
							private: true,
							defaultBranch: "main",
						},
					],
					installationUrl: "https://example.invalid",
				}),
			).toString("base64"),
		});
	});
	await c.send("Page.navigate", { url: stack.origin });
	await delay(12000);
	r.card = await c.eval<string>(
		`(document.querySelector('[role=dialog], [data-kind=privacy-card], .desktop-privacy-card')?.outerHTML ?? 'none').slice(0,200)`,
		false,
	);
	r.hasContinue = await c.eval<boolean>(
		`[...document.querySelectorAll('button')].some(e => e.textContent.trim()==='Continue')`,
		false,
	);
	r.body = await c.eval<string>(`document.body.innerText.slice(0,300)`, false);
	r.rect1 = rect();
	const m = /\{(\d+), (\d+), (\d+), (\d+)\}/.exec(r.rect1 as string);
	const win = (name: string) => {
		const q = /(-?\d+), (-?\d+), (\d+), (\d+)/.exec(rect());
		if (q)
			sh(
				`screencapture -x -R${q[1]},${q[2]},${q[3]},${q[4]} ${join(shots, name + ".png")}`,
			);
		else sh(`screencapture -x ${join(shots, name + "-screen.png")}`);
	};
	win("1-launch");
	// resize through the window system
	r.resize = sh(
		`osascript -e 'tell application "System Events" to tell (first process whose unix id is ${app.pid}) to set size of window 1 to {900, 600}'`,
	);
	await delay(1500);
	r.rect2 = rect();
	win("2-resized");
	r.bodyAfterResize = await c.eval<string>(
		`JSON.stringify([innerWidth, innerHeight])`,
		false,
	);
	r.fs = sh(
		`osascript -e 'tell application "System Events" to tell (first process whose unix id is ${app.pid}) to set value of attribute "AXFullScreen" of window 1 to true'`,
	);
	await delay(3500);
	sh(`screencapture -x ${join(shots, "3-fullscreen.png")}`);
	r.fsInner = await c.eval<string>(
		`JSON.stringify([innerWidth, innerHeight])`,
		false,
	);
	r.fsAfter = sh(
		`osascript -e 'tell application "System Events" to tell (first process whose unix id is ${app.pid}) to get value of attribute "AXFullScreen" of window 1'`,
	);
	sh(
		`osascript -e 'tell application "System Events" to tell (first process whose unix id is ${app.pid}) to set value of attribute "AXFullScreen" of window 1 to false'`,
	);
	await delay(2500);
	r.fsOut = await c.eval<string>(
		`JSON.stringify([innerWidth, innerHeight])`,
		false,
	);
	r.m = m?.[0];
	writeFileSync(join(shots, "report.json"), JSON.stringify(r, null, 2));
	console.log(JSON.stringify(r, null, 2));
	// hold open for the caller
	await delay(Number(process.env.HOLD_MS ?? 5000));
} finally {
	app.kill();
}
