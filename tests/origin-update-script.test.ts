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
const RELEASE_OLDER = "c".repeat(32);
const TUNNEL = "ytimesy-origin-cloudflared";
const folders: string[] = [];
afterEach(() => {
	for (const folder of folders.splice(0))
		rmSync(folder, { recursive: true, force: true });
});

type Setup = {
	readonly instance?: string;
	/**
	 * The rollout parameter on each read, in order (the last value repeats):
	 * a string for one value, an array for a sequence. Undefined: no parameter.
	 */
	readonly rollout?: string | readonly string[];
	/** How long ago the rollout parameter was written, in seconds. */
	readonly rolloutAgeSeconds?: number;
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
	for (const id of [RELEASE_OLD, RELEASE_NEW, RELEASE_OLDER])
		mkdirSync(join(dir, "root/releases", id, "output/public"), {
			recursive: true,
		});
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
	if (setup.rollout !== undefined) {
		const values =
			typeof setup.rollout === "string" ? [setup.rollout] : setup.rollout;
		ssm("rollout.seq", `${values.join("\n")}\n`);
		ssm("rollout.age", String(setup.rolloutAgeSeconds ?? 5));
	}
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
	writeFileSync(join(dir, "tunnel.state"), "active\n");
	const stub = (name: string, text: string) => {
		writeFileSync(join(dir, "bin", name), `#!/bin/bash\n${text}\n`);
		chmodSync(join(dir, "bin", name), 0o755);
	};
	// aws ssm get-parameter --name /p/<n> ...: the stored value, else a failure.
	// rollout reads pop the sequence (the last value repeats); a read that asks
	// for LastModifiedDate answers how old the parameter is.
	stub(
		"aws",
		`if [ "$2" = "get-parameter" ]; then
  n=$(basename "$4")
  if [ "$n" = rollout ]; then
    [ -f "${dir}/ssm/rollout.seq" ] || exit 255
    case "$*" in
    *LastModifiedDate*) node -e 'console.log(new Date(Date.now()-process.argv[1]*1000).toISOString())' "$(cat "${dir}/ssm/rollout.age")" ;;
    *) first=$(head -n 1 "${dir}/ssm/rollout.seq"); printf '%s\\n' "$first"; [ "$(wc -l < "${dir}/ssm/rollout.seq")" -gt 1 ] && tail -n +2 "${dir}/ssm/rollout.seq" > "${dir}/ssm/rollout.seq.next" && mv "${dir}/ssm/rollout.seq.next" "${dir}/ssm/rollout.seq" ;;
    esac
    exit 0
  fi
  [ -f "${dir}/ssm/$n" ] && cat "${dir}/ssm/$n" || exit 255; exit 0
fi
if [ "$2" = "get-parameters-by-path" ]; then echo '{"Parameters":[]}'; exit 0; fi
exit 1`,
	);
	// systemctl: logged; the tunnel's state is tracked so is-active/stop/start behave.
	stub(
		"systemctl",
		`echo "$@" >> "${dir}/systemctl.log"
case "$1 $2" in
"is-active --quiet") [ "$(cat "${dir}/tunnel.state")" = active ] ;;
"stop ${TUNNEL}") echo stopped > "${dir}/tunnel.state" ;;
"start ${TUNNEL}") echo active > "${dir}/tunnel.state" ;;
esac`,
	);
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
		? readFileSync(join(dir, "systemctl.log"), "utf8")
				.trim()
				.split("\n")
				.filter((line) => !line.startsWith("is-active"))
		: [];
	const buildEnv = existsSync(join(dir, "run/ytimesy-origin-build.env"))
		? readFileSync(join(dir, "run/ytimesy-origin-build.env"), "utf8")
		: "";
	return {
		status: result.status,
		output: `${result.stdout}${result.stderr}`,
		calls: log,
		restarts: log.filter((line) => line.startsWith("restart")).length,
		tunnel: readFileSync(join(dir, "tunnel.state"), "utf8").trim(),
		applied: existsSync(join(dir, "root/applied"))
			? readFileSync(join(dir, "root/applied"), "utf8").trim()
			: null,
		bad: existsSync(join(dir, "root/bad")),
		buildEnv,
		dir,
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

	it("gives the server the earlier releases' client files to fall back on, never its own", () => {
		const result = run({ applied: true });
		const line = result.buildEnv
			.split("\n")
			.find((entry) => entry.startsWith("YTIMESY_PUBLIC_FALLBACK_DIRS="));
		expect(line).toBeDefined();
		expect(line).toContain(`releases/${RELEASE_OLD}/output/public`);
		expect(line).toContain(`releases/${RELEASE_OLDER}/output/public`);
		expect(line).not.toContain(`releases/${RELEASE_NEW}/`);
	});
});

describe("a blue/green swap (the rollout parameter)", () => {
	it("serve: keeps serving the release it runs, then applies when the swap ends", () => {
		const result = run({
			applied: true,
			rollout: ["i-me=serve,i-other=prepare", "i-me=serve,i-other=out", "*"],
		});
		expect(result.status).toBe(0);
		expect(result.restarts).toBe(1);
		expect(result.applied).toBe(`releases/${RELEASE_NEW}.tgz rev-1`);
		// It never left the tunnel, so it never touches it.
		expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
	});

	it("prepare: leaves the tunnel, applies the release, and stays out until the swap ends", () => {
		const result = run({
			applied: true,
			rollout: [
				"i-me=prepare,i-other=serve",
				"i-me=prepare,i-other=serve",
				"*",
			],
		});
		expect(result.calls).toEqual([
			`stop ${TUNNEL}`,
			"restart ytimesy-origin-edge ytimesy-origin-web",
			`start ${TUNNEL}`,
		]);
		expect(result.tunnel).toBe("active");
		expect(result.applied).toBe(`releases/${RELEASE_NEW}.tgz rev-1`);
	});

	it("prepare: gives up after 30 minutes and rejoins rather than stay out for good", () => {
		const result = run({
			applied: true,
			rollout: "i-me=prepare,i-other=serve",
		});
		// The hold never ends: the script gives up after its time limit and rejoins.
		expect(result.tunnel).toBe("active");
		expect(result.restarts).toBe(1);
	}, 60_000);

	it("out: leaves the tunnel, applies the release, and rejoins when the swap ends", () => {
		const result = run({
			applied: true,
			rollout: ["i-me=out,i-other=serve", "i-me=out,i-other=serve", "*"],
		});
		expect(result.calls).toEqual([
			`stop ${TUNNEL}`,
			"restart ytimesy-origin-edge ytimesy-origin-web",
			`start ${TUNNEL}`,
		]);
	});

	it("a server the swap does not name keeps serving", () => {
		const result = run({
			applied: true,
			instance: "i-me",
			rollout: ["i-other=prepare,i-third=serve", "*"],
		});
		expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
		expect(result.restarts).toBe(1);
	});

	it("does not mistake a longer instance id for its own", () => {
		const result = run({
			applied: true,
			instance: "i-me",
			rollout: ["i-me2=out,i-xme=out", "*"],
		});
		expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
	});

	it("a fresh server never waits and never leaves the tunnel", () => {
		const result = run({ applied: false, rollout: "i-me=out,i-other=prepare" });
		expect(result.restarts).toBe(1);
		expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
	});

	it("ignores a hold nobody has touched for 30 minutes (a deploy that died)", () => {
		const result = run({
			applied: true,
			rollout: "i-me=out,i-other=prepare",
			rolloutAgeSeconds: 31 * 60,
		});
		expect(result.restarts).toBe(1);
		expect(result.calls.some((call) => call.includes(TUNNEL))).toBe(false);
	});

	it("prepare: a release that fails its health check rolls back and stays out of the tunnel", () => {
		const result = run({
			applied: true,
			healthy: false,
			rollout: [
				"i-me=prepare,i-other=serve",
				"i-me=prepare,i-other=serve",
				"*",
			],
		});
		expect(result.output).toContain(
			`release ${RELEASE_NEW} failed its health check`,
		);
		expect(result.bad).toBe(true);
		expect(result.restarts).toBe(2);
		// Out while it failed, back only when the hold ends.
		expect(result.calls[0]).toBe(`stop ${TUNNEL}`);
		expect(result.calls.at(-1)).toBe(`start ${TUNNEL}`);
	});
});
