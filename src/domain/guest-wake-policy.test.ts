import { execFileSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdtempSync,
	readFileSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { guestWakePolicyScript } from "./guest-wake-policy";

/** Runs the script against a stand-in systemctl that logs its calls. */
function machine(systemctl = "exit 0") {
	const root = mkdtempSync(join(tmpdir(), "wake-policy-"));
	const log = join(root, "calls");
	writeFileSync(log, "");
	writeFileSync(
		join(root, "systemctl"),
		`#!/bin/sh\necho "$@" >> '${log}'\n${systemctl}\n`,
	);
	chmodSync(join(root, "systemctl"), 0o755);
	const conf = (service: string) =>
		join(root, "units", `${service}.service.d`, "90-ytimesy-wake.conf");
	return {
		conf,
		calls: () => readFileSync(log, "utf8").trim().split("\n").filter(Boolean),
		run: () =>
			execFileSync("bash", ["-c", guestWakePolicyScript(join(root, "units"))], {
				env: { ...process.env, PATH: `${root}:${process.env.PATH}` },
			}),
	};
}

describe("a machine that wakes with its clock jumped ahead", () => {
	it("does not restart its system services, nor run missed daily chores", () => {
		const vm = machine();
		vm.run();
		for (const service of [
			"systemd-journald",
			"systemd-udevd",
			"systemd-resolved",
		])
			expect(readFileSync(vm.conf(service), "utf8")).toBe(
				"[Service]\nWatchdogSec=0\n",
			);
		expect(vm.calls()).toEqual([
			"disable --now man-db.timer dpkg-db-backup.timer",
			"daemon-reload",
			// Last: a reload, also the one inside `disable`, turns it back on.
			"service-watchdogs no",
		]);
	});

	it("is done once per machine", () => {
		const vm = machine();
		vm.run();
		vm.run();
		expect(vm.calls()).toHaveLength(3);
	});

	it("never fails the turn, and is tried again when systemd refused", () => {
		const vm = machine("exit 1");
		expect(() => vm.run()).not.toThrow();
		expect(existsSync(vm.conf("systemd-resolved"))).toBe(false);
	});
});
