import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { chooseSdkScript, oldestSdkForModel } from "./claude-agent-sdk";

// The real shell script on folders of its own: every program that could
// install something (npm, sudo, setsid, flock) is a stand-in here.
const PINNED = "0.3.400";
let dir = "";
let root = "";
let opt = "";
const packages = (at: string, version: string) =>
	join(at, version, "node_modules/@anthropic-ai");
function sdk(at: string, version: string, claude = "exit 0") {
	const base = packages(at, version);
	mkdirSync(join(base, "claude-agent-sdk"), { recursive: true });
	mkdirSync(join(base, "claude-agent-sdk-linux-x64"), { recursive: true });
	writeFileSync(join(base, "claude-agent-sdk/sdk.mjs"), "");
	const binary = join(base, "claude-agent-sdk-linux-x64/claude");
	writeFileSync(binary, `#!/bin/sh\n${claude}\n`);
	chmodSync(binary, 0o755);
}
const installs = () => {
	try {
		return readFileSync(join(dir, "installs"), "utf8").trim().split("\n")
			.length;
	} catch {
		return 0;
	}
};
function choose(
	options: { oldest?: string | null; turn?: string; install?: string } = {},
) {
	const result = spawnSync(
		"bash",
		[
			"-c",
			chooseSdkScript({
				roots: [root, opt],
				pinned: PINNED,
				oldest: options.oldest === undefined ? "0.3.321" : options.oldest,
				turnDirectory: join(dir, "turns", options.turn ?? "one"),
				installScript:
					options.install ?? `echo installed >> '${join(dir, "installs")}'`,
				log: join(dir, "install"),
			}),
		],
		{
			encoding: "utf8",
			env: { PATH: `${join(dir, "bin")}:/usr/bin:/bin`, HOME: dir },
		},
	);
	return { code: result.status, out: result.stdout.trim() };
}

beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "yt sdk-"));
	root = join(dir, "sdks");
	opt = join(dir, "opt");
	mkdirSync(join(dir, "bin"));
	// In the foreground, so the test can read what it did.
	writeFileSync(join(dir, "bin/setsid"), '#!/bin/sh\nexec "$@"\n');
	for (const name of ["npm", "sudo", "claude"])
		writeFileSync(
			join(dir, "bin", name),
			`#!/bin/sh\necho ${name} >> '${join(dir, "forbidden")}'\nexit 1\n`,
		);
	for (const name of ["setsid", "npm", "sudo", "claude"])
		chmodSync(join(dir, "bin", name), 0o755);
});
afterEach(() => {
	const forbidden = existsSync(join(dir, "forbidden"));
	rmSync(dir, { recursive: true, force: true });
	expect(forbidden).toBe(false);
});
/** The background install writes its exit code last. */
async function installed() {
	for (let i = 0; i < 100 && !existsSync(join(dir, "install.status")); i++)
		await new Promise((done) => setTimeout(done, 20));
}

describe("which SDK on the machine a turn uses", () => {
	it("the pinned one when it is there: nothing printed, nothing installed", () => {
		sdk(root, PINNED);
		sdk(root, "0.3.358");
		expect(choose()).toEqual({ code: 0, out: "" });
		expect(installs()).toBe(0);
	});

	it("the newest older one that is new enough, while the pinned one is installed behind it", async () => {
		sdk(root, "0.3.99");
		sdk(root, "0.3.321");
		sdk(root, "0.3.358");
		expect(choose()).toEqual({ code: 0, out: join(root, "0.3.358") });
		await installed();
		expect(installs()).toBe(1);
	});

	it("waits for the pinned one when no version there is new enough for the model", () => {
		sdk(root, "0.3.321");
		expect(choose({ oldest: "0.3.354" })).toEqual({ code: 78, out: "" });
		expect(installs()).toBe(0);
	});

	it("waits when the model's first version is not known, or nothing is installed", () => {
		expect(choose().code).toBe(78);
		sdk(root, "0.3.358");
		expect(choose({ oldest: null }).code).toBe(78);
	});

	it("never one newer than the pin: the pin may have been moved back", () => {
		sdk(root, "0.3.401");
		expect(choose().code).toBe(78);
	});

	it("skips a half-installed or broken one, and a folder that is not a version", () => {
		sdk(root, "0.3.358", "exit 3");
		sdk(root, "0.3.357.tmp");
		mkdirSync(packages(root, "0.3.356"), { recursive: true });
		expect(choose().code).toBe(78);
		sdk(root, "0.3.321");
		expect(choose().out).toBe(join(root, "0.3.321"));
	});

	it("keeps a turn on the version it started with, also once the pinned one is there", async () => {
		sdk(root, "0.3.358");
		expect(choose().out).toBe(join(root, "0.3.358"));
		await installed();
		sdk(root, PINNED);
		expect(choose().out).toBe(join(root, "0.3.358"));
		// The next turn switches.
		expect(choose({ turn: "two" })).toEqual({ code: 0, out: "" });
		expect(installs()).toBe(1);
	});

	it("keeps a turn that started on the pinned version there when the pin moves meanwhile", () => {
		const turn = join(dir, "turns/one");
		mkdirSync(turn, { recursive: true });
		writeFileSync(join(turn, "sdk"), join(root, "0.3.358"));
		sdk(root, "0.3.358");
		sdk(root, PINNED);
		expect(choose().out).toBe(join(root, "0.3.358"));
	});

	it("records the pinned version for its turn too", () => {
		sdk(root, PINNED);
		choose();
		expect(readFileSync(join(dir, "turns/one/sdk"), "utf8")).toBe(
			join(root, PINNED),
		);
	});

	it("finds one that the box's setup put in the shared folder, and follows a link", () => {
		sdk(opt, "0.3.358");
		expect(choose().out).toBe(join(opt, "0.3.358"));
		mkdirSync(root, { recursive: true });
		symlinkSync(join(opt, "0.3.358"), join(root, "0.3.358"));
		expect(choose({ turn: "two" }).out).toBe(join(root, "0.3.358"));
	});

	it("says a background install failed, and tries it once an hour, not on every turn", async () => {
		sdk(root, "0.3.358");
		const install = `echo installed >> '${join(dir, "installs")}'; exit 9`;
		expect(choose({ install }).out).toBe(join(root, "0.3.358"));
		await installed();
		expect(choose({ install, turn: "two" }).out).toBe(
			`${join(root, "0.3.358")}\nfailed 9`,
		);
		expect(installs()).toBe(1);
	});
});

describe("the oldest SDK that is right for a model", () => {
	it("is the one whose Claude Code first knows it, and never one our runner was not checked on", () => {
		expect(oldestSdkForModel("claude-opus-5-6")).toBe("0.3.354");
		expect(oldestSdkForModel("claude-opus-5-5")).toBe("0.3.321");
	});
	it("is unknown for a model without a recorded first version", () => {
		expect(oldestSdkForModel("claude-next-9")).toBeNull();
		expect(oldestSdkForModel("claude-fable-5-1")).toBeNull();
	});
});
