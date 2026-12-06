// Workspaces as Docker containers: every docker call goes through `docker`
// (argv only, never a shell string). Where a step must run a script inside the
// container, the script is a constant (workspace-common.mjs) and user input
// reaches it only as positional arguments ($1, $2, …) or on stdin. Secrets (git
// tokens, exec env) travel on stdin, so they never appear in a process list or
// on disk. createDockerBackend at the end is the Backend (backend.mjs) built
// from these.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, statfsSync } from "node:fs";
import { parseCpuPercent } from "./density.mjs";
import {
	BASE_IMAGE_TAG,
	CHECKOUT_SCRIPT,
	CHECKPOINT_SCRIPT,
	EXEC_SCRIPT,
	MAX_FILE_BYTES,
	MAX_OUTPUT_BYTES,
	PORT_RELAY_SCRIPT,
	PTY_HANGUP_SCRIPT,
	PTY_INNER_SCRIPT,
	PTY_OUTER_SCRIPT,
	PTY_RESIZE_SCRIPT,
	READ_SCRIPT,
	WORKSPACE_ROOT,
	WORKSPACE_USER,
	WRITE_SCRIPT,
	envOnStdin,
	failure,
	gitTokenEnv,
	isWorkspaceId,
	ptyStateDirectory,
} from "./workspace-common.mjs";

const CONTAINER_PREFIX = "ytimesy-ws-";
const FORK_IMAGE_REPOSITORY = "ytimesy-workspace-fork";
const LABEL_ID = "ytimesy.workspace";
const LABEL_CPU = "ytimesy.cpu";
const LABEL_MEMORY = "ytimesy.memory-mib";
const LABEL_DISK = "ytimesy.disk-mib";
const LABEL_FORK_IMAGE = "ytimesy.fork-image";

export function containerName(id) {
	return `${CONTAINER_PREFIX}${id}`;
}

export function forkImageName(newId) {
	return `${FORK_IMAGE_REPOSITORY}:${newId}`;
}

export function createArgs({ id, cpu, memoryMiB, diskMiB, image, runtime, diskQuota = false }, forkImage) {
	return [
		"run",
		"--detach",
		"--name",
		containerName(id),
		"--label",
		`${LABEL_ID}=${id}`,
		"--label",
		`${LABEL_CPU}=${cpu}`,
		"--label",
		`${LABEL_MEMORY}=${memoryMiB}`,
		"--label",
		`${LABEL_DISK}=${diskMiB}`,
		...(forkImage ? ["--label", `${LABEL_FORK_IMAGE}=${forkImage}`] : []),
		`--runtime=${runtime}`,
		`--cpus=${cpu}`,
		`--memory=${memoryMiB}m`,
		// Swap would let a workspace exceed its memory share of the host.
		`--memory-swap=${memoryMiB}m`,
		"--pids-limit=8192",
		...(diskQuota ? ["--storage-opt", `size=${diskMiB}m`] : []),
		"--restart=unless-stopped",
		"--init",
		"--hostname=workspace",
		`--workdir=${WORKSPACE_ROOT}`,
		"--",
		image,
		"sleep",
		"infinity",
	];
}

/**
 * `timeout` runs inside the container, so a timed-out command dies there too,
 * not only the docker CLI. The script changes into `cwd` itself so a missing
 * directory is an ordinary failed command, not a Docker error.
 */
export function execArgs(id, { command, cwd, timeoutMs }) {
	return [
		"exec",
		"--interactive",
		"--user",
		WORKSPACE_USER,
		"--workdir",
		WORKSPACE_ROOT,
		containerName(id),
		"timeout",
		"--kill-after=5",
		`${timeoutMs / 1000}s`,
		"bash",
		"-c",
		EXEC_SCRIPT,
		"workspace-exec",
		command,
		cwd,
	];
}

const scriptArgs = (id, user, script, ...args) => [
	"exec",
	"--interactive",
	"--user",
	user,
	containerName(id),
	"bash",
	"-c",
	script,
	"workspace-script",
	...args,
];

export const prepareRootArgs = (id) => [
	"exec",
	"--user",
	"0",
	containerName(id),
	"install",
	"-d",
	"-o",
	WORKSPACE_USER,
	"-g",
	WORKSPACE_USER,
	WORKSPACE_ROOT,
];
/** Where the host's repository mirror is copied inside a workspace for the checkout, then removed. */
export const MIRROR_DIRECTORY = "/tmp/ytimesy-mirror";
export const checkoutArgs = (id, { url, ref, wipRef }, mirror = "") =>
	scriptArgs(id, WORKSPACE_USER, CHECKOUT_SCRIPT, url, ref, wipRef ?? "", ...(mirror ? [mirror] : []));
export const mirrorCopyArgs = (id, hostPath) => ["cp", `${hostPath}/.`, `${containerName(id)}:${MIRROR_DIRECTORY}`];
export const mirrorRemoveArgs = (id) => ["exec", "--user", "root", containerName(id), "rm", "-rf", "--", MIRROR_DIRECTORY];
export const checkpointArgs = (id, { remote, ref, message }) => scriptArgs(id, WORKSPACE_USER, CHECKPOINT_SCRIPT, remote, ref, message);
export const readArgs = (id, path) => scriptArgs(id, WORKSPACE_USER, READ_SCRIPT, path);
export const writeArgs = (id, path, mode) =>
	scriptArgs(id, WORKSPACE_USER, WRITE_SCRIPT, path, mode === undefined ? "" : mode.toString(8).padStart(4, "0"));

export function ptyArgs(id, { session, cols, rows, cwd, command }) {
	return [
		"exec",
		"--interactive",
		"--user",
		WORKSPACE_USER,
		"--workdir",
		WORKSPACE_ROOT,
		"--env",
		"TERM=xterm-256color",
		containerName(id),
		"bash",
		"-c",
		PTY_OUTER_SCRIPT,
		"workspace-pty",
		ptyStateDirectory(session),
		String(cols),
		String(rows),
		cwd,
		command,
		PTY_INNER_SCRIPT,
	];
}

export const ptyResizeArgs = (id, session, cols, rows) => [
	"exec",
	"--user",
	WORKSPACE_USER,
	containerName(id),
	"bash",
	"-c",
	PTY_RESIZE_SCRIPT,
	"workspace-pty-resize",
	ptyStateDirectory(session),
	String(cols),
	String(rows),
];

/** docker exec leaves the command running when its CLI goes: the hangup ends the PTY's processes too. */
export const ptyHangupArgs = (id, session, running = true) => [
	"exec",
	"--user",
	WORKSPACE_USER,
	containerName(id),
	"bash",
	"-c",
	PTY_HANGUP_SCRIPT,
	"workspace-pty-hangup",
	ptyStateDirectory(session),
	running ? "hangup" : "cleanup",
];

export const containerAddressArgs = (id) => [
	"container",
	"inspect",
	"--format",
	"{{range .NetworkSettings.Networks}}{{.IPAddress}} {{end}}",
	"--",
	containerName(id),
];

/** The first IPv4 address in `docker inspect`'s answer, never a loopback one; null when there is none. */
export function containerAddress(output) {
	const address = output
		.split(/\s+/)
		.find((value) => /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.test(value) && value.split(".").every((part) => Number(part) <= 255));
	return address && !address.startsWith("127.") ? address : null;
}

export const portRelayArgs = (id, port) => [
	"exec",
	"--interactive",
	"--user",
	WORKSPACE_USER,
	containerName(id),
	"node",
	"-e",
	PORT_RELAY_SCRIPT,
	String(port),
];

export const pauseArgs = (id) => ["pause", containerName(id)];
export const unpauseArgs = (id) => ["unpause", containerName(id)];
export const startArgs = (id) => ["start", containerName(id)];
export const removeArgs = (id) => ["rm", "--force", "--volumes", containerName(id)];
export const inspectArgs = (id) => ["container", "inspect", "--", containerName(id)];
/** A paused parent is already frozen; only a running one needs pausing for a consistent copy. */
/**
 * gVisor keeps /tmp in memory, so `docker commit` leaves it out of a fork. The
 * parent's /tmp (per-session prompts, tool state) is copied across as a
 * base64 tar through exec; over 32 MiB it is not copied at all.
 */
export const tmpCopyOutArgs = (id) => [
	"exec",
	"--user",
	WORKSPACE_USER,
	containerName(id),
	"bash",
	"-c",
	'[ "$(du -sk /tmp 2>/dev/null | cut -f1)" -le 32768 ] && tar -C /tmp -cf - . 2>/dev/null | base64 -w0',
];
export const tmpCopyInArgs = (id) => [
	"exec",
	"--interactive",
	"--user",
	WORKSPACE_USER,
	containerName(id),
	"bash",
	"-c",
	"base64 -d | tar -C /tmp -xf - 2>/dev/null",
];
export const forkCommitArgs = (id, newId, pauseFirst = true) => ["commit", `--pause=${pauseFirst}`, containerName(id), forkImageName(newId)];

/**
 * Templates: a built workspace (repository checked out, dependencies installed)
 * kept as a named image on this host. A chat then starts from it with the
 * usual create (`image`, `checkout`): the checkout script finds the repository
 * already there and only fetches what changed. Names have the shape of a
 * workspace id, so the routes treat them alike.
 */
export const TEMPLATE_REPOSITORY = "ytimesy-template";
export const templateImageName = (name) => `${TEMPLATE_REPOSITORY}:${name}`;
export const templateCommitArgs = (id, name, pauseFirst = true) => ["commit", `--pause=${pauseFirst}`, containerName(id), templateImageName(name)];
export const templateListArgs = () => ["image", "ls", "--filter", `reference=${TEMPLATE_REPOSITORY}:*`, "--format", "{{.Tag}}\t{{.Size}}\t{{.CreatedAt}}"];
export const templateRemoveArgs = (name) => ["image", "rm", "--", templateImageName(name)];
export const listArgs = () => ["ps", "--all", "--filter", `label=${LABEL_ID}`, "--format", `{{.Label "${LABEL_ID}"}}`];
/** Memory-resident workspaces: running or paused (`docker ps` without --all), unlike listArgs which includes stopped ones. */
export const residentListArgs = () => ["ps", "--filter", `label=${LABEL_ID}`, "--format", `{{.Label "${LABEL_ID}"}}`];
export const stopArgs = (id) => ["stop", "--time", "20", containerName(id)];
export const statsArgs = () => ["stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}}"];



/** Free disk where Docker keeps its data, MiB (null when it cannot be read). */
export function readHostDiskFreeMiB(stat = statfsSync, path = "/var/lib/docker") {
	try {
		const info = stat(path);
		return Math.floor((Number(info.bavail) * Number(info.bsize)) / (1024 * 1024));
	} catch {
		return null;
	}
}

/**
 * Runs the docker CLI with an argv array (shell: false). Output beyond
 * `maxOutput` bytes is dropped and flagged, never a reason to kill the command.
 * The CLI sees only the host's PATH and Docker settings.
 */
const dockerEnvironment = () => {
	const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: process.env.HOME ?? "/root" };
	for (const name of ["DOCKER_HOST", "DOCKER_CONFIG", "DOCKER_CONTEXT"]) if (process.env[name]) env[name] = process.env[name];
	return env;
};

/** A long-lived docker CLI (a PTY, a port relay) whose stdio the caller streams. */
export function spawnDockerCli(args) {
	return spawn("docker", args, { shell: false, env: dockerEnvironment(), stdio: ["pipe", "pipe", "pipe"] });
}

export function dockerCli(args, { input, timeoutMs = 10 * 60_000, maxOutput = MAX_OUTPUT_BYTES } = {}) {
	return new Promise((resolve) => {
		const child = spawn("docker", args, { shell: false, env: dockerEnvironment(), stdio: ["pipe", "pipe", "pipe"] });
		const collect = () => ({ chunks: [], size: 0, truncated: false });
		const out = collect();
		const err = collect();
		const take = (sink) => (chunk) => {
			const room = maxOutput - sink.size;
			if (room <= 0) return void (sink.truncated = true);
			if (chunk.length > room) sink.truncated = true;
			const kept = chunk.length > room ? chunk.subarray(0, room) : chunk;
			sink.chunks.push(kept);
			sink.size += kept.length;
		};
		child.stdout.on("data", take(out));
		child.stderr.on("data", take(err));
		let killed = false;
		const timer = setTimeout(() => {
			killed = true;
			child.kill("SIGKILL");
		}, timeoutMs);
		const finish = (exitCode, signal, failure) => {
			clearTimeout(timer);
			resolve({
				stdout: Buffer.concat(out.chunks),
				stderr: failure ? Buffer.from(String(failure)) : Buffer.concat(err.chunks),
				exitCode,
				signal,
				killed,
				truncated: out.truncated || err.truncated,
				stdoutTruncated: out.truncated,
				stderrTruncated: err.truncated,
			});
		};
		child.once("error", (error) => finish(127, null, `docker could not start (${error.code ?? error.message})`));
		child.once("close", (code, signal) => finish(code, signal));
		child.stdin.on("error", () => {});
		child.stdin.end(input ?? Buffer.alloc(0));
	});
}

export async function detectRuntime(docker) {
	const result = await docker(["info", "--format", "{{json .Runtimes}}"], { timeoutMs: 30_000 });
	if (result.exitCode !== 0) throw new Error(`docker info failed: ${result.stderr.toString().trim()}`);
	return Object.hasOwn(JSON.parse(result.stdout.toString() || "{}"), "runsc") ? "runsc" : "runc";
}

/** Builds ytimesy-workspace:base from the Dockerfile in `directory` unless it is already there. */
/** The label naming the Dockerfile (and base image) an image was built from. */
const IMAGE_SOURCE_LABEL = "ytimesy.image-source";

/**
 * Builds the base image unless the one there was built from this Dockerfile
 * and base image: a host whose agent was updated (packages added, e.g. tmux,
 * which every agent command runs in) rebuilds it, where a fixed tag kept the
 * old image forever. Running workspaces keep the image they started from.
 */
export async function ensureBaseImage(docker, { directory, baseImage = "ubuntu:24.04", readFile = readFileSync }) {
	const source = createHash("sha256")
		.update(readFile(`${directory}/Dockerfile`))
		.update(`\0${baseImage}`)
		.digest("hex")
		.slice(0, 32);
	const inspected = await docker(["image", "inspect", "--format", `{{index .Config.Labels "${IMAGE_SOURCE_LABEL}"}}`, "--", BASE_IMAGE_TAG], { timeoutMs: 30_000 });
	if (inspected.exitCode === 0 && inspected.stdout.toString().trim() === source) return { built: false };
	const result = await docker(["build", "--build-arg", `BASE_IMAGE=${baseImage}`, "--label", `${IMAGE_SOURCE_LABEL}=${source}`, "--tag", BASE_IMAGE_TAG, "--", directory], {
		timeoutMs: 30 * 60_000,
	});
	if (result.exitCode !== 0) throw new Error(`docker build failed: ${result.stderr.toString().slice(-2000)}`);
	return { built: true };
}


/**
 * The Backend (backend.mjs) for Docker containers under runc or gVisor.
 * `docker` and `spawnDocker` are dockerCli and spawnDockerCli, or test doubles
 * with the same answers. Timeouts are the ones each call always had.
 */
export function createDockerBackend({ docker = dockerCli, spawnDocker = spawnDockerCli, runtime, diskQuota = false, diskFree = () => readHostDiskFreeMiB() } = {}) {
	const run = async (step, args, options) => {
		const result = await docker(args, options);
		if (result.exitCode !== 0) throw failure(step, result);
		return result;
	};
	const ids = (result) => result.stdout.toString().split("\n").filter(isWorkspaceId);

	return {
		kind: "docker",
		runtime,
		defaultImage: BASE_IMAGE_TAG,
		diskFreeMiB: diskFree,

		async inspect(id) {
			const result = await docker(inspectArgs(id), { timeoutMs: 30_000 });
			if (result.exitCode !== 0) {
				if (/no such (container|object)/i.test(result.stderr.toString())) return null;
				throw failure("docker inspect", result);
			}
			const [container] = JSON.parse(result.stdout.toString());
			const labels = container.Config?.Labels ?? {};
			return {
				id,
				paused: Boolean(container.State?.Paused),
				running: Boolean(container.State?.Running),
				cpu: Number(labels[LABEL_CPU]),
				memoryMiB: Number(labels[LABEL_MEMORY]),
				diskMiB: Number(labels[LABEL_DISK]),
				forkImage: labels[LABEL_FORK_IMAGE] || null,
			};
		},
		async listIds() {
			return ids(await run("docker ps", listArgs(), { timeoutMs: 30_000 }));
		},
		async residentIds() {
			return ids(await run("docker ps", residentListArgs(), { timeoutMs: 30_000 }));
		},
		async create(spec, forkImage) {
			await run("docker run", createArgs({ ...spec, runtime, diskQuota }, forkImage), { timeoutMs: 10 * 60_000 });
			await run("workspace setup", prepareRootArgs(spec.id), { timeoutMs: 60_000 });
		},
		async start(id) {
			await run("docker start", startArgs(id), { timeoutMs: 60_000 });
		},
		async stop(id) {
			await run("docker stop", stopArgs(id), { timeoutMs: 90_000 });
		},
		async pause(id) {
			await run("docker pause", pauseArgs(id), { timeoutMs: 60_000 });
		},
		async unpause(id, { timeoutMs = 60_000 } = {}) {
			await run("docker unpause", unpauseArgs(id), { timeoutMs });
		},
		async remove(id, { timeoutMs = 120_000 } = {}) {
			await run("docker rm", removeArgs(id), { timeoutMs });
		},
		async removeImage(image, { timeoutMs = 120_000 } = {}) {
			await docker(["image", "rm", "--", image], { timeoutMs });
		},

		exec: (id, request) =>
			docker(execArgs(id, request), { input: envOnStdin(request.env), timeoutMs: request.timeoutMs + 30_000, maxOutput: MAX_OUTPUT_BYTES }),
		readFile: (id, path) => docker(readArgs(id, path), { timeoutMs: 120_000, maxOutput: MAX_FILE_BYTES }),
		async writeFile(id, { path, bytes, mode }) {
			await run("write", writeArgs(id, path, mode), { input: bytes, timeoutMs: 120_000 });
		},
		async checkout(id, checkout, { mirrored }) {
			await run("checkout", checkoutArgs(id, checkout, mirrored ? MIRROR_DIRECTORY : ""), {
				input: envOnStdin(gitTokenEnv(checkout.token)),
				timeoutMs: 15 * 60_000,
			});
		},
		checkpoint: (id, target) => docker(checkpointArgs(id, target), { input: envOnStdin(gitTokenEnv(target.token)), timeoutMs: 10 * 60_000 }),
		async copyMirrorIn(id, hostPath) {
			await run("mirror copy", mirrorCopyArgs(id, hostPath), { timeoutMs: 5 * 60_000 });
		},
		async removeMirror(id) {
			await docker(mirrorRemoveArgs(id), { timeoutMs: 60_000 }).catch(() => {});
		},
		async copyScratch(fromId, toId) {
			const copied = await docker(tmpCopyOutArgs(fromId), { timeoutMs: 120_000 });
			const packed = copied.exitCode === 0 ? copied.stdout.toString().trim() : "";
			if (packed) await docker(tmpCopyInArgs(toId), { input: packed, timeoutMs: 120_000 });
		},

		async commitFork(id, newId, { pauseFirst }) {
			try {
				await run("docker commit", forkCommitArgs(id, newId, pauseFirst), { timeoutMs: 30 * 60_000 });
			} catch (error) {
				// A failed commit may still have left the image behind.
				await docker(["image", "rm", "--", forkImageName(newId)], { timeoutMs: 60_000 });
				throw error;
			}
			return forkImageName(newId);
		},
		async commitTemplate(id, name, { pauseFirst }) {
			await run("docker commit", templateCommitArgs(id, name, pauseFirst), { timeoutMs: 30 * 60_000 });
			return templateImageName(name);
		},
		async templates() {
			const result = await docker(templateListArgs(), { timeoutMs: 30_000 });
			if (result.exitCode !== 0) throw failure("docker image ls", result);
			return result.stdout
				.toString()
				.split("\n")
				.filter(Boolean)
				.map((line) => {
					const [name, size, createdAt] = line.split("\t");
					return { name, size, createdAt };
				});
		},
		async removeTemplate(name) {
			const result = await docker(templateRemoveArgs(name), { timeoutMs: 120_000 });
			if (result.exitCode === 0) return true;
			if (/no such image/i.test(result.stderr.toString())) return false;
			throw failure("docker image rm", result);
		},

		async cpuPercentages() {
			const cpu = new Map();
			const stats = await docker(statsArgs(), { timeoutMs: 30_000 });
			if (stats.exitCode === 0)
				for (const line of stats.stdout.toString().split("\n")) {
					const [name, percent] = line.trim().split(/\s+/);
					if (name?.startsWith(CONTAINER_PREFIX)) cpu.set(name.slice(CONTAINER_PREFIX.length), parseCpuPercent(percent));
				}
			return cpu;
		},

		spawnPty: (id, request) => spawnDocker(ptyArgs(id, request)),
		async resizePty(id, session, cols, rows) {
			await docker(ptyResizeArgs(id, session, cols, rows), { timeoutMs: 15_000 });
		},
		async hangupPty(id, session, running) {
			await docker(ptyHangupArgs(id, session, running), { timeoutMs: 15_000 });
		},
		async address(id) {
			const inspected = await run("docker inspect", containerAddressArgs(id), { timeoutMs: 30_000 });
			return containerAddress(inspected.stdout.toString());
		},
		spawnRelay: (id, port) => spawnDocker(portRelayArgs(id, port)),
	};
}
