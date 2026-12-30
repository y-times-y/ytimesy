import { spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { guestMemoryPolicyScript } from "./guest-memory-policy";
import {
	GUEST_METADATA_BLOCK_SCRIPT,
	guestMetadataBlockCommand,
} from "./guest-network-guard";
import { guestWakePolicyScript } from "./guest-wake-policy";

let dir: string;
beforeEach(() => {
	dir = mkdtempSync(join(tmpdir(), "ytimesy-memory-policy-"));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const systemctl = (body: string) => {
	writeFileSync(
		join(dir, "systemctl"),
		`#!/bin/sh\necho "$*" >> "${dir}/calls"\n${body}\n`,
	);
	chmodSync(join(dir, "systemctl"), 0o755);
};
const run = () =>
	spawnSync("/bin/sh", ["-c", guestMemoryPolicyScript(join(dir, "units"))], {
		env: { PATH: `${dir}:/usr/bin:/bin` },
		encoding: "utf8",
	});
const file = () =>
	join(dir, "units/freestyle-vms-agent.service.d/10-ytimesy-memory.conf");
const calls = () => readFileSync(join(dir, "calls"), "utf8").trim().split("\n");

it("keeps the exec service when one of its commands is killed for memory, and sets it once", () => {
	systemctl("exit 0");
	expect(run().status).toBe(0);
	expect(readFileSync(file(), "utf8")).toBe("[Service]\nOOMPolicy=continue\n");
	expect(calls()).toEqual(["cat freestyle-vms-agent.service", "daemon-reload"]);
	expect(run().status).toBe(0);
	expect(calls()).toHaveLength(2);
});

it("changes nothing and never fails on a machine without that service", () => {
	systemctl("exit 1");
	expect(run()).toMatchObject({ status: 0, stdout: "", stderr: "" });
	expect(existsSync(file())).toBe(false);
});

it("tries again next turn when systemd did not take it", () => {
	systemctl('[ "$1" != daemon-reload ]');
	expect(run().status).toBe(0);
	expect(existsSync(file())).toBe(false);
});

it("goes out with every turn's root block, after it, so a refused block still fails", () => {
	const sent = /printf %s (\S+) \|/.exec(guestMetadataBlockCommand())?.[1];
	expect(Buffer.from(sent ?? "", "base64").toString()).toBe(
		`${GUEST_METADATA_BLOCK_SCRIPT}\n${guestMemoryPolicyScript()}\n{\n${guestWakePolicyScript()}\n} </dev/null >/dev/null 2>&1 &`,
	);
});
