// The start that makes a test's profile hung on a hosted Mac (2026-12-24): the
// app's main process answered nothing for 90 s, and nothing about it was kept.
import {
	chmodSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { type E2eContext, pairBaseProfile } from "../e2e/harness";

const PRINTED = "the last line before the hang";
/**
 * Stands in for the app: it opens its debugging port, has one page process,
 * prints a line, and then its main thread never comes back. A short program it
 * started ends meanwhile, and nobody collects it.
 */
const HUNG_APP = `#!${process.execPath}
const port = Number(process.argv.find((a) => a.startsWith("--remote-debugging-port=")).split("=")[1]);
// The page process ends with the app: its input closes.
require("node:child_process").spawn(process.execPath, ["-e", "process.stdin.resume()", "--", "--type=renderer"], { stdio: ["pipe", "ignore", "ignore"] });
require("node:child_process").execFile("/bin/echo", ["what", "it was"], () => {});
require("node:http").createServer().listen(port, "127.0.0.1", () => {
	require("node:fs").writeSync(1, ${JSON.stringify(`${PRINTED}\n`)});
	Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0);
});
`;

const root = mkdtempSync(join(tmpdir(), "ytimesy-setup-start-"));
afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

it.skipIf(process.platform === "win32")(
	"a hung start of a profile being set up leaves what its main process did, its processes and what it printed",
	async () => {
		const artifacts = join(root, "artifacts");
		mkdirSync(artifacts);
		vi.stubEnv("E2E_ARTIFACTS", artifacts);
		const said = vi.spyOn(console, "error").mockImplementation(() => undefined);
		const app = join(root, "hung-app");
		writeFileSync(app, HUNG_APP);
		chmodSync(app, 0o755);
		const context = {
			root,
			origin: "http://127.0.0.1:9",
			cdpPort: 23_561,
		} as E2eContext;

		await expect(
			pairBaseProfile(context, join(root, "profile-typing"), "cookie", {
				app,
				waitMs: 6_000,
				silentMs: 1_000,
			}),
		).rejects.toThrow("the app's main process did not answer /json");

		const kept = readdirSync(artifacts);
		expect(kept).toHaveLength(1);
		expect(kept[0]).toMatch(/^setup-profile-typing-\d+-failed\.txt$/);
		const text = readFileSync(join(artifacts, kept[0] as string), "utf8");
		const pid = Number(text.match(/the app: pid (\d+), exit none/)?.[1]);
		expect(pid).toBeGreaterThan(0);
		expect(text).toContain("the app's main process did not answer /json");
		expect(text).toContain("its pages: no answer");
		// The app itself, and its page process (Linux pads the columns).
		expect(text).toMatch(new RegExp(`^${pid} +\\d+ .*hung-app`, "m"));
		expect(text).toMatch(new RegExp(`^\\d+ +${pid} .*--type=renderer`, "m"));
		expect(text).toContain(PRINTED);
		// A dead child has no command any more: the trail says what it was.
		const dead = text.match(new RegExp(`^(\\d+) +${pid} +Z`, "m"))?.[1];
		expect(dead).toBeDefined();
		expect(text).toMatch(
			new RegExp(`^\\d+ ms pid ${dead} /bin/echo what it was$`, "m"),
		);
		if (process.platform === "darwin") {
			expect(text).toContain(`--- sample of ${pid}\n`);
			expect(text).toContain("Call graph:");
		}
		expect(said).toHaveBeenCalled();
		// Nothing is left running.
		expect(() => process.kill(pid, 0)).toThrow();
	},
	70_000,
);
