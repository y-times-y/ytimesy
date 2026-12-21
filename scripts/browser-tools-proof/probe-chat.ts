// Opens a saved profile in the hidden app and prints what the page shows for its chats (diagnosis only).
import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { Cdp, launch, pageTarget } from "../ademark/lib";

const out = process.argv[2] as string;
const profile = process.argv[3] as string;
const stack = JSON.parse(readFileSync(join(out, "stack.json"), "utf8"));
const app = launch({
	profile,
	origin: stack.origin,
	port: 9991,
	home: homedir(),
	extraEnv: {
		YTIMESY_LOCAL_FIRST: "*",
		YTIMESY_DEV_AUTO_RECOVERY_FILE: join(out, "probe-recovery.txt"),
		YTIMESY_DEV_AUTO_CONFIRM: "1",
		YTIMESY_DEV_HIDE_WINDOW: "1",
	},
});
try {
	const t = await pageTarget(9991, 90_000, (u) => u.startsWith(stack.origin));
	const c = await Cdp.connect(t.webSocketDebuggerUrl);
	await delay(15_000);
	console.log("url", await c.eval<string>("location.href", false));
	const list = await c.eval<unknown>(
		`window.ytimesyDesktop.chats.list().then(r => JSON.stringify(r).slice(0, 1500))`,
	);
	console.log("chats.list", list);
	console.log(
		"main",
		(await c.eval<string>(`document.querySelector("main")?.innerText`, false))
			?.replace(/\n+/g, " | ")
			.slice(0, 800),
	);
} finally {
	await app.quit().catch(() => app.kill());
}
