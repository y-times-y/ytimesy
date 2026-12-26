import { type ChildProcess, spawn } from "node:child_process";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, expect, it } from "vitest";

/** The app stands in as a process of its own, so it can die as an app does. */
const APP = `
const { createLeftoverGuard } = await import(process.argv[1]);
const guard = createLeftoverGuard();
process.stdin.on("data", (lines) => {
	for (const line of String(lines).trim().split("\\n")) guard.watch(JSON.parse(line));
	process.stdout.write("ok");
});
`;
const left: ChildProcess[] = [];
afterEach(() => {
	for (const child of left.splice(0)) child.kill("SIGKILL");
});
const alive = (child: ChildProcess) =>
	child.exitCode === null && child.signalCode === null;
const command = () => {
	const child = spawn("sleep", ["300"], { detached: true, stdio: "ignore" });
	left.push(child);
	return child;
};
const app = () => {
	const child = spawn(
		process.execPath,
		[
			"--experimental-strip-types",
			"--input-type=module",
			"-e",
			APP,
			path.join(import.meta.dirname, "leftover-guard.ts"),
		],
		{ stdio: ["pipe", "pipe", "inherit"] },
	);
	left.push(child);
	return {
		child,
		watch: (pids: (number | undefined)[]) =>
			new Promise<void>((done) => {
				child.stdout?.once("data", () => done());
				child.stdin?.write(`${JSON.stringify(pids)}\n`);
			}),
	};
};
const until = async (check: () => boolean) => {
	const end = Date.now() + 5_000;
	while (!check() && Date.now() < end) await delay(20);
	return check();
};

it.skipIf(process.platform === "win32")(
	"ends what the app left running the moment the app is killed, and only what it still watched",
	async () => {
		const [server, finished] = [command(), command()];
		const { child, watch } = app();
		await watch([server.pid, finished.pid]);
		await watch([server.pid]);
		await delay(200);
		expect(alive(server)).toBe(true);
		child.kill("SIGKILL");
		expect(await until(() => !alive(server))).toBe(true);
		expect(server.signalCode).toBe("SIGTERM");
		expect(alive(finished)).toBe(true);
	},
	20_000,
);

it.skipIf(process.platform === "win32")(
	"does not keep the app open",
	async () => {
		const { child, watch } = app();
		await watch([command().pid]);
		child.stdin?.end();
		expect(await until(() => !alive(child))).toBe(true);
		expect(child.exitCode).toBe(0);
	},
	20_000,
);
