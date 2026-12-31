// The evidence of an app that hung while starting (2026-12-24): four samples at
// once ran out of time together, two of them of children already dead, and
// nothing said so.
import { expect, it } from "vitest";
import { type Run, runFor, sampleStuck } from "../e2e/stuck-process";

const LINES = [
	"100 1 S< 01:33 0.0 Electron /x/Electron /x/desktop --app-url=http://127.0.0.1",
	"101 100 S< 01:32 0.9 Electron /x/Electron Helper --type=gpu-process",
	"102 100 S< 01:32 0.0 Electron /x/Electron Helper (Renderer) --type=renderer",
	"103 100 Z< 01:32 0.0 node <defunct>",
];

it("looks at the main process alone, then at its pages, never at a dead child", async () => {
	const order: string[] = [];
	let open = 0;
	const run: Run = async (_command, args) => {
		const pid = args[0] as string;
		if (pid === "100") expect(open).toBe(0);
		open++;
		order.push(pid);
		await new Promise((done) => setTimeout(done, 5));
		if (pid !== "100") expect(order[0]).toBe("100");
		open--;
		return { out: `stacks of ${pid}\nTotal number in stack: 1`, ended: null };
	};
	const said = await sampleStuck(100, LINES, run);
	expect(order).toEqual(["100", "102"]);
	expect(said[0]).toBe("--- sample of 100\nstacks of 100\n");
});

it.skipIf(process.platform === "win32")(
	"says that a look was cut short, or why it failed",
	async () => {
		const slow = await runFor("/bin/sh", ["-c", "echo begun; sleep 5"], 300);
		expect(slow.ended).toContain("before it had an answer");
		expect(slow.out).toBe("begun");
		const failed = await runFor(
			"/bin/sh",
			["-c", "echo no >&2; exit 3"],
			5_000,
		);
		expect(failed).toEqual({ out: "no", ended: "failed (3)" });
		const [own] = await sampleStuck(100, LINES, async () => slow);
		expect(own).toMatch(/^--- sample of 100: stopped after/);
	},
);
