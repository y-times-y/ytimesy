import { execFileSync, spawnSync } from "node:child_process";
import {
	chmodSync,
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

/**
 * The script every origin server runs each minute (infra/origin/user-data.sh):
 * it applies the release the pointer names. Run here as it is, with AWS,
 * systemd and curl replaced by stubs, to prove what a server does when the
 * pointer moves: when it restarts, when it waits its turn (a rolling release),
 * and what it logs. Nothing here touches AWS.
 */
const template = readFileSync(
	join(import.meta.dirname, "..", "infra", "origin", "user-data.sh"),
	"utf8",
);

function updateScript(): string {
	const start = template.indexOf(
		"cat > /usr/local/sbin/ytimesy-origin-update <<'SCRIPT'\n",
	);
	expect(start).toBeGreaterThan(-1);
	const body = template.slice(start).split("\n").slice(1);
	const end = body.indexOf("SCRIPT");
	return `${body.slice(0, end).join("\n")}\n`;
}

const RELEASE_OLD = "a".repeat(32);
const RELEASE_NEW = "b".repeat(32);
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		rmSync(folder, { recursive: true, force: true });
});

type Setup = {
	readonly instance?: string;
	/** The rollout parameter, or undefined when none exists. */
	readonly rollout?: string;
	/** Whether this server already runs RELEASE_OLD. */
	readonly applied?: boolean;
	readonly healthy?: boolean;
	readonly pointer?: string;
};

function run(setup: Setup) {
	const dir = mkdtempSync(join(tmpdir(), "ytimesy-update-script-"));
	folders.push(dir);
	for (const name of ["bin", "ssm", "run", "root/releases"])
		mkdirSync(join(dir, name), { recursive: true });
	for (const id of [RELEASE_OLD, RELEASE_NEW])
		mkdirSync(join(dir, "root/releases", id), { recursive: true });
	const script = updateScript()
		.replaceAll("/opt/ytimesy", join(dir, "root"))
		.replaceAll("/run/", `${join(dir, "run")}/`)
		.replaceAll("__REGION__", "us-east-1")
		.replaceAll("__RELEASE_BUCKET__", "bucket")
		.replaceAll("__SSM_PREFIX__", "/p")
		.replaceAll("__KEEP_RELEASES__", "3")
		.replaceAll("__EDGE_PORT__", "8787")
		.replaceAll("__WEB_PORT__", "3000");
	writeFileSync(join(dir, "update.sh"), script);
	const ssm = (name: string, value: string) =>
		writeFileSync(join(dir, "ssm", name), value);
	ssm("release", setup.pointer ?? `releases/${RELEASE_NEW}.tgz`);
	ssm("env-rev", "rev-1");
	if (setup.rollout !== undefined) ssm("rollout", setup.rollout);
	if (setup.applied) {
		writeFileSync(
			join(dir, "root/applied"),
			`releases/${RELEASE_OLD}.tgz rev-1\n`,
		);
		writeFileSync(join(dir, "run/ytimesy-origin.env"), "X=1\n");
		execFileSync("ln", [
			"-sfn",
			join(dir, "root/releases", RELEASE_OLD),
			join(dir, "root/current"),
		]);
	}
	const stub = (name: string, text: string) => {
		writeFileSync(join(dir, "bin", name), `#!/bin/bash\n${text}\n`);
		chmodSync(join(dir, "bin", name), 0o755);
	};
	// aws ssm get-parameter --name /p/<n> ... prints the stored value, else fails.
	stub(
		"aws",
		`if [ "$2" = "get-parameter" ]; then n=$(basename "$4"); [ -f "${dir}/ssm/$n" ] && cat "${dir}/ssm/$n" || exit 255; exit 0; fi
if [ "$2" = "get-parameters-by-path" ]; then echo '{"Parameters":[]}'; exit 0; fi
exit 1`,
	);
	stub("systemctl", `echo "$@" >> "${dir}/systemctl.log"`);
	stub("sleep", "exit 0");
	// GNU mv -T (the instance's mv): the stub drops the flag for the test machine.
	stub("mv", `[ "$1" = "-T" ] && shift; exec /bin/mv "$@"`);
	stub(
		"curl",
		`case "$*" in
*169.254.169.254/latest/api/token*) echo token ;;
*meta-data/instance-id*) echo "${setup.instance ?? "i-me"}" ;;
*healthz*) ${setup.healthy === false ? "exit 22" : "exit 0"} ;;
*) exit 22 ;;
esac`,
	);
	const result = spawnSync("bash", [join(dir, "update.sh")], {
		encoding: "utf8",
		env: { PATH: `${join(dir, "bin")}:${process.env.PATH}`, HOME: dir },
	});
	const log = existsSync(join(dir, "systemctl.log"))
		? readFileSync(join(dir, "systemctl.log"), "utf8").trim().split("\n")
		: [];
	return {
		status: result.status,
		output: `${result.stdout}${result.stderr}`,
		calls: log,
		restarts: log.filter((line) => line.startsWith("restart")).length,
		applied: existsSync(join(dir, "root/applied"))
			? readFileSync(join(dir, "root/applied"), "utf8").trim()
			: null,
		bad: existsSync(join(dir, "root/bad")),
	};
}

describe("a server applying the release the pointer names", () => {
	it("restarts once and says the new release is healthy", () => {
		const result = run({ applied: true });
		expect(result.status).toBe(0);
		expect(result.restarts).toBe(1);
		expect(result.output).toContain(`release ${RELEASE_NEW} is healthy`);
		expect(result.applied).toBe(`releases/${RELEASE_NEW}.tgz rev-1`);
	});

	it("does nothing when it already runs the pointer's release", () => {
		const result = run({
			applied: true,
			pointer: `releases/${RELEASE_OLD}.tgz`,
		});
		expect(result.restarts).toBe(0);
	});

	it("marks a release that fails its health check as bad and rolls back", () => {
		const result = run({ applied: true, healthy: false });
		expect(result.output).toContain(
			`release ${RELEASE_NEW} failed its health check`,
		);
		expect(result.output).toContain(`rolled back to ${RELEASE_OLD}`);
		expect(result.restarts).toBe(2);
		expect(result.bad).toBe(true);
	});

	it("names its own instance in every line it logs, so a deploy can tell the servers apart", () => {
		const result = run({ applied: true, instance: "i-0abc" });
		for (const line of result.output.split("\n").filter(Boolean))
			expect(line).toContain("[i-0abc]");
	});
});

describe("a rolling release (the rollout parameter)", () => {
	it("waits its turn: a server not in the list keeps the release it runs", () => {
		const result = run({ applied: true, instance: "i-me", rollout: "i-other" });
		expect(result.status).toBe(0);
		expect(result.restarts).toBe(0);
		expect(result.applied).toBe(`releases/${RELEASE_OLD}.tgz rev-1`);
	});

	it("applies when its instance is in the list", () => {
		for (const rollout of ["i-me", "i-other,i-me", "i-me,i-other"]) {
			const result = run({ applied: true, instance: "i-me", rollout });
			expect(result.restarts).toBe(1);
		}
	});

	it("applies when the list is * (the end of a rollout) or there is none", () => {
		expect(run({ applied: true, rollout: "*" }).restarts).toBe(1);
		expect(run({ applied: true }).restarts).toBe(1);
	});

	it("does not match a longer instance id that merely contains its own", () => {
		const result = run({
			applied: true,
			instance: "i-me",
			rollout: "i-me2,i-xme",
		});
		expect(result.restarts).toBe(0);
	});

	it("never waits when nothing is applied yet (a fresh server)", () => {
		const result = run({ applied: false, rollout: "i-other" });
		expect(result.restarts).toBe(1);
		expect(result.output).toContain(`release ${RELEASE_NEW} is healthy`);
	});
});

describe("stepping out of the tunnel during a rolling release", () => {
	const TUNNEL = "ytimesy-origin-cloudflared";

	it("leaves the tunnel before restarting and rejoins it when healthy", () => {
		const result = run({ applied: true, instance: "i-me", rollout: "i-me" });
		expect(result.calls).toEqual([
			`stop ${TUNNEL}`,
			"restart ytimesy-origin-edge ytimesy-origin-web",
			`start ${TUNNEL}`,
		]);
	});

	it("rejoins the tunnel after rolling back a release that failed its health check", () => {
		const result = run({
			applied: true,
			instance: "i-me",
			rollout: "i-me",
			healthy: false,
		});
		expect(result.calls[0]).toBe(`stop ${TUNNEL}`);
		expect(result.calls.at(-1)).toBe(`start ${TUNNEL}`);
		expect(result.restarts).toBe(2);
	});

	it("never touches the tunnel outside a rolling release (one server would go dark)", () => {
		for (const rollout of [undefined, "*"]) {
			const result = run({ applied: true, rollout });
			expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
		}
		const fresh = run({ applied: false, rollout: "i-other" });
		expect(fresh.calls.some((call) => call.includes(TUNNEL))).toBe(false);
	});
});
