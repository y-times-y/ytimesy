import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import { endProcessTree, processCommandLine } from "./process-tree";

const running = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

it("names a running process by its command line, and ends it with what it started", async () => {
	const parent = spawn(
		process.execPath,
		[
			"-e",
			"const c=require('child_process').spawn(process.execPath,['-e','setInterval(()=>{},1000)']);console.log(c.pid);setInterval(()=>{},1000)",
			"marker-of-this-test",
		],
		{
			stdio: ["ignore", "pipe", "ignore"],
			detached: process.platform !== "win32",
			windowsHide: true,
		},
	);
	const pid = parent.pid as number;
	const child = Number(
		await new Promise((resolve) =>
			parent.stdout.once("data", (chunk) => resolve(String(chunk))),
		),
	);
	expect(running(child)).toBe(true);
	expect(processCommandLine(pid)).toContain("marker-of-this-test");
	const exited = new Promise((resolve) => parent.once("exit", resolve));
	endProcessTree(pid);
	await exited;
	await expect.poll(() => running(child), { timeout: 5_000 }).toBe(false);
	await expect
		.poll(() => processCommandLine(pid), { timeout: 5_000 })
		.toBeNull();
}, 30_000);
