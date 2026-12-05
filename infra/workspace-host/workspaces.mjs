// Workspaces as Docker containers: every docker call goes through `docker`
// (argv only, never a shell string). Where a step must run a script inside the
// container, the script is a constant and user input reaches it only as
// positional arguments ($1, $2, …) or on stdin. Secrets (git tokens, exec env)
// travel on stdin, so they never appear in a process list or on disk.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, statfsSync } from "node:fs";
import { connect as connectTcpSocket } from "node:net";
import { posix } from "node:path";
import { DENSITY, freeSlotsFor, idleToStop, parseCpuPercent, parseMemAvailableMiB } from "./density.mjs";
import { Duplex } from "node:stream";

export const WORKSPACE_ROOT = "/workspace";
export const BASE_IMAGE_TAG = "ytimesy-workspace:base";
export const WORKSPACE_USER = "agent";
export const MAX_OUTPUT_BYTES = 8 * 1024 * 1024;
export const MAX_EXEC_MS = 900_000;
export const DEFAULT_EXEC_MS = 120_000;
export const MAX_FILE_BYTES = 32 * 1024 * 1024;
/** The default workspace (2 vCPU, 8 GiB) that capacity is counted in. */
export const DEFAULT_WORKSPACE = { cpu: 2, memoryMiB: 8192 };
/** The most memory one workspace may be given (the largest machine size): a ceiling, not a reservation. */
export const MAX_WORKSPACE_MEMORY_MIB = 16_384;
/** Kept for the host itself: the OS, Docker, the agent, cloudflared and gVisor's per-sandbox overhead. */
export const HOST_RESERVED_MEMORY_MIB = 3072;
const CONTAINER_PREFIX = "ytimesy-ws-";
const FORK_IMAGE_REPOSITORY = "ytimesy-workspace-fork";
const LABEL_ID = "ytimesy.workspace";
const LABEL_CPU = "ytimesy.cpu";
const LABEL_MEMORY = "ytimesy.memory-mib";
const LABEL_DISK = "ytimesy.disk-mib";
const LABEL_FORK_IMAGE = "ytimesy.fork-image";
const BOT_NAME = "ytimesy-agent[bot]";
const BOT_EMAIL = "328807657+ytimesy-agent[bot]@users.noreply.github.com";

export class WorkspaceError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

const invalid = (message) => new WorkspaceError(400, message);

export function isWorkspaceId(id) {
	return typeof id === "string" && /^[a-z0-9-]{8,64}$/.test(id);
}

/**
 * Directories inside the container the edge may read and write: the checkout,
 * and the per-session files it keeps in /tmp and the agent's home (prompts,
 * tool state, model sign-in files), and the project's secrets file
 * (AGENT_SECRETS_DIRECTORY in src/domain/project-secret.ts: /var/tmp, which
 * survives a reboot; refused here, every EC2 turn of a project with secrets
 * failed on 2026-11-30). Paths are the container's own: reads and writes run
 * inside it, never on the host.
 */
export const AGENT_SECRETS_DIRECTORY = "/var/tmp/ytimesy-secrets";
const FILE_ROOTS = [WORKSPACE_ROOT, "/tmp", `/home/${WORKSPACE_USER}`, AGENT_SECRETS_DIRECTORY];

/** The absolute container path `path` names (relative ones under /workspace), or null outside FILE_ROOTS. */
export function workspacePath(path) {
	if (typeof path !== "string" || path.length === 0 || path.length > 4096 || path.includes("\0")) return null;
	const full = posix.resolve(WORKSPACE_ROOT, path);
	if (full === WORKSPACE_ROOT) return full;
	return FILE_ROOTS.some((root) => full.startsWith(`${root}/`)) ? full : null;
}

export function containerName(id) {
	return `${CONTAINER_PREFIX}${id}`;
}

export function forkImageName(newId) {
	return `${FORK_IMAGE_REPOSITORY}:${newId}`;
}

/** floor((host memory - the host reserve) / a workspace's 8 GiB): memory is never overcommitted (a workspace may use all of its limit). */
export function defaultCapacity(totalMemoryBytes) {
	const usable = totalMemoryBytes - HOST_RESERVED_MEMORY_MIB * 1024 * 1024;
	return Math.max(1, Math.floor(usable / (DEFAULT_WORKSPACE.memoryMiB * 1024 * 1024)));
}

const isGitUrl = (url) => typeof url === "string" && url.length <= 2048 && /^(https:\/\/|file:\/\/\/)[^\s\0]+$/.test(url);
const isGitRef = (ref) =>
	typeof ref === "string" && /^(?!-)[A-Za-z0-9._/-]{1,255}$/.test(ref) && !ref.includes("..") && !ref.includes("//");
const isToken = (token) => typeof token === "string" && token.length > 0 && token.length <= 4096 && !/[\0\r\n]/.test(token);
const isImage = (image) => typeof image === "string" && /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/.test(image);
const isEnvName = (name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
const positiveInteger = (value, max) => Number.isInteger(value) && value > 0 && value <= max;

/** A create request checked against the protocol; throws a 400 on anything else. */
export function parseCreateRequest(body) {
	const { id, cpu, memoryMiB, diskMiB, image, checkout } = body ?? {};
	if (!isWorkspaceId(id)) throw invalid("id must match ^[a-z0-9-]{8,64}$");
	if (typeof cpu !== "number" || !(cpu > 0 && cpu <= 64)) throw invalid("cpu must be a number in (0, 64]");
	// Memory is a ceiling, not a reservation (admission follows real memory, density.mjs).
	if (!positiveInteger(memoryMiB, MAX_WORKSPACE_MEMORY_MIB) || memoryMiB < 256)
		throw invalid(`memoryMiB must be an integer in [256, ${MAX_WORKSPACE_MEMORY_MIB}]`);
	if (!positiveInteger(diskMiB, 4_194_304)) throw invalid("diskMiB must be a positive integer");
	if (image !== undefined && !isImage(image)) throw invalid("image is not a valid image reference");
	if (checkout !== undefined) {
		if (!checkout || typeof checkout !== "object") throw invalid("checkout must be an object");
		if (!isGitUrl(checkout.url)) throw invalid("checkout.url must be an https:// or file:/// URL");
		if (!isGitRef(checkout.ref)) throw invalid("checkout.ref is not a valid ref");
		if (checkout.token !== undefined && !isToken(checkout.token)) throw invalid("checkout.token is not valid");
		if (checkout.wipRef !== undefined && !isGitRef(checkout.wipRef)) throw invalid("checkout.wipRef is not a valid ref");
	}
	return {
		id,
		cpu,
		memoryMiB,
		diskMiB,
		image,
		checkout: checkout && { url: checkout.url, ref: checkout.ref, token: checkout.token, wipRef: checkout.wipRef },
	};
}

/** A snapshot request: the template's name, shaped like a workspace id. */
export function parseSnapshotRequest(body) {
	const { name } = body ?? {};
	if (!isWorkspaceId(name)) throw invalid("name must match ^[a-z0-9-]{8,64}$");
	return { name };
}

export function parseExecRequest(body) {
	const { command, cwd, timeoutMs = DEFAULT_EXEC_MS, env = {} } = body ?? {};
	if (typeof command !== "string" || command.length === 0 || command.includes("\0")) throw invalid("command must be a non-empty string");
	const directory = cwd === undefined ? WORKSPACE_ROOT : workspacePath(cwd);
	if (!directory) throw invalid("cwd must stay inside /workspace, /tmp or the agent home");
	if (!positiveInteger(timeoutMs, MAX_EXEC_MS)) throw invalid(`timeoutMs must be an integer in [1, ${MAX_EXEC_MS}]`);
	if (!env || typeof env !== "object" || Array.isArray(env)) throw invalid("env must be an object");
	for (const [name, value] of Object.entries(env)) {
		if (!isEnvName(name) || typeof value !== "string" || value.includes("\0")) throw invalid(`env ${name} is not valid`);
	}
	return { command, cwd: directory, timeoutMs, env };
}

export function parseWriteRequest(body) {
	const path = workspacePath(body?.path);
	if (!path || path === WORKSPACE_ROOT) throw invalid("path must name a file inside /workspace");
	if (typeof body.base64 !== "string") throw invalid("base64 must be a string");
	const mode = body.mode;
	if (mode !== undefined && !(Number.isInteger(mode) && mode >= 0 && mode <= 0o7777)) throw invalid("mode must be an integer in [0, 0o7777]");
	const bytes = Buffer.from(body.base64, "base64");
	if (bytes.length > MAX_FILE_BYTES) throw new WorkspaceError(413, "file too large");
	return { path, bytes, mode };
}

export function parseReadRequest(body) {
	const path = workspacePath(body?.path);
	if (!path) throw invalid("path must stay inside /workspace");
	return { path };
}

/** What a PTY runs when the edge names no command: an interactive login shell. */
export const PTY_DEFAULT_COMMAND = "exec bash -i";
export const MAX_PTY_COLS = 1000;
export const MAX_PTY_ROWS = 1000;
const PTY_STATE_ROOT = "/tmp/ytimesy-pty";

const sizeParameter = (params, name, fallback, max) => {
	const raw = params.get(name);
	if (raw === null) return fallback;
	const value = Number(raw);
	if (!Number.isInteger(value) || value < 1 || value > max) throw invalid(`${name} must be an integer in [1, ${max}]`);
	return value;
};

/** The PTY upgrade's query (cols, rows, cwd, command) checked; `session` names its state directory in the container. */
export function parsePtyRequest(params) {
	const cols = sizeParameter(params, "cols", 80, MAX_PTY_COLS);
	const rows = sizeParameter(params, "rows", 24, MAX_PTY_ROWS);
	const cwd = params.has("cwd") ? workspacePath(params.get("cwd")) : WORKSPACE_ROOT;
	if (!cwd) throw invalid("cwd must stay inside /workspace, /tmp or the agent home");
	const command = params.get("command") ?? PTY_DEFAULT_COMMAND;
	if (command.length === 0 || command.length > 65_536 || command.includes("\0")) throw invalid("command must be a non-empty string");
	return { session: randomBytes(16).toString("hex"), cols, rows, cwd, command };
}

/** 80, 443 and the unprivileged ports: the ones a workspace's own servers listen on. */
export function isProxyPort(port) {
	return Number.isInteger(port) && (port === 80 || port === 443 || (port >= 1024 && port <= 65_535));
}

export function parseCheckpointRequest(body) {
	const { remote, ref, token, message = "ytimesy checkpoint" } = body ?? {};
	if (!isGitUrl(remote)) throw invalid("remote must be an https:// or file:/// URL");
	if (!isGitRef(ref) || !ref.startsWith("refs/")) throw invalid("ref must be a full ref under refs/");
	if (token !== undefined && !isToken(token)) throw invalid("token is not valid");
	if (typeof message !== "string" || message.length === 0 || message.length > 4096 || message.includes("\0")) throw invalid("message is not valid");
	return { remote, ref, token, message };
}

/** NUL-separated NAME=value pairs: the in-container scripts export them before running anything. */
export function envOnStdin(env) {
	return Buffer.from(Object.entries(env).map(([name, value]) => `${name}=${value}\0`).join(""), "utf8");
}

/** Git settings that send `token` with this one git command only (never stored in .git/config). */
export function gitTokenEnv(token) {
	if (!token) return {};
	const basic = Buffer.from(`x-access-token:${token}`).toString("base64");
	return { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "http.extraHeader", GIT_CONFIG_VALUE_0: `Authorization: Basic ${basic}` };
}

const READ_STDIN_ENV = `while IFS= read -r -d '' pair; do export "$pair"; done`;

const EXEC_SCRIPT = `${READ_STDIN_ENV}; cd -- "$2" || exit 1; exec bash -lc "$1"`;

/**
 * Run as the agent user, so the checkout is the agent's own and the edge's
 * turn works in it as it does in a Freestyle machine's $HOME/<repo>: the turn
 * names the signed-in user and installs the managed hooks there each turn,
 * and each agent step writes the agent's ~/.gitconfig include that sends
 * GitHub URLs through the edge's git proxy grant. Until then the bot is the
 * identity, as when the user is unknown. The token reaches git on stdin
 * only; origin stays GitHub's plain URL. refs/ytimesy/base records the
 * chat's base, as a Freestyle clone does.
 */
export function checkoutScript(root) {
	return `set -euo pipefail
url=$1; ref=$2; wip=$3; mirror=\${4:-}
${READ_STDIN_ENV}
export GIT_TERMINAL_PROMPT=0
git config --global --fixed-value --get safe.directory '${root}' >/dev/null || git config --global --add safe.directory '${root}'
cd '${root}'
if [ ! -d .git ]; then
	git -c init.defaultBranch=ytimesy-checkout init -q
	git remote add origin "$url"
fi
# The host's verified local copy of the repository (repo-cache.mjs), when it
# made one: the branch comes from it, not GitHub. Any failure falls back to
# GitHub, which is what every checkout did before the cache.
cached=0
if [ -n "$mirror" ] && [ -d "$mirror" ]; then
	git -c safe.directory="$mirror" fetch -q --no-tags "$mirror" "+refs/heads/$ref:refs/remotes/origin/$ref" && cached=1 || cached=0
fi
if [ "$cached" = 0 ]; then git fetch -q origin; fi
if git rev-parse -q --verify "refs/remotes/origin/$ref" >/dev/null; then
	git checkout -q -B "$ref" "refs/remotes/origin/$ref"
	git branch -q --set-upstream-to="origin/$ref" "$ref"
else
	git fetch -q origin "$ref"
	git checkout -q --detach FETCH_HEAD
fi
git config --local user.name >/dev/null || git config --local user.name '${BOT_NAME}'
git config --local user.email >/dev/null || git config --local user.email '${BOT_EMAIL}'
git rev-parse -q --verify refs/ytimesy/base >/dev/null || git update-ref refs/ytimesy/base HEAD
if [ -n "$wip" ]; then
	git fetch -q origin "$wip"
	# The saved tree goes back on the commit it was saved on (its parent: the
	# chat's HEAD then, unpushed commits included), not on a newer branch tip,
	# where it read as reverting every newer file (2026-12-01).
	if parent=$(git rev-parse -q --verify 'FETCH_HEAD^1'); then git reset -q --hard "$parent"; fi
	git restore -q --source=FETCH_HEAD --worktree -- .
fi`;
}

const CHECKOUT_SCRIPT = checkoutScript(WORKSPACE_ROOT);

/**
 * Folders that package managers, bundlers and tools rebuild from the
 * repository (dependencies, build caches, virtualenvs). Untracked ones that no
 * .gitignore covers are left out of a saved work tree (a repository without a
 * .gitignore would otherwise push all of node_modules and fail or crawl).
 * Only untracked files are ever left out: tracked files, and every other
 * untracked file, are saved. Deliberately not here: dist, build, out, target,
 * vendor, which can hold hand-written files.
 */
export const REGENERABLE_FOLDERS = [
	"node_modules", ".next", ".nuxt", ".svelte-kit", ".turbo", ".parcel-cache",
	".cache", "__pycache__", ".venv", "venv", ".pytest_cache", ".mypy_cache",
	".tox", ".gradle", ".pnpm-store", ".npm",
];
const REGENERABLE_PATTERN = `(^|/)(${REGENERABLE_FOLDERS.map((name) => name.replace(/\./g, "\\.")).join("|")})/`;

// A scratch index seeded from the user's index: the user's branch, HEAD and
// index stay as they were, and only the pushed ref learns the new commit.
export function checkpointScript(root) {
	return `set -euo pipefail
remote=$1; ref=$2; message=$3
${READ_STDIN_ENV}
export GIT_TERMINAL_PROMPT=0
cd '${root}'
git_dir=$(git rev-parse --absolute-git-dir)
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
export GIT_INDEX_FILE="$scratch/index"
if [ -f "$git_dir/index" ]; then cp "$git_dir/index" "$GIT_INDEX_FILE"; fi
head=$(git rev-parse -q --verify 'HEAD^{commit}' || true)
# The push ignores every git config (the agent's ~/.gitconfig and the
# checkout's own send GitHub URLs through the edge's git proxy, which takes
# no hidden refs: every save failed, 2026-11-30): it runs from a bare
# repository borrowing the checkout's objects, with only the token header.
push() {
	git init -q --bare "$scratch/push.git"
	echo "$git_dir/objects" > "$scratch/push.git/objects/info/alternates"
	GIT_CONFIG_GLOBAL=/dev/null GIT_CONFIG_NOSYSTEM=1 git --git-dir="$scratch/push.git" push -q "$remote" "+$1:$ref"
}
# Tracked changes and deletions, then every untracked file except the
# regenerable folders' (REGENERABLE_FOLDERS): same as add -A otherwise.
git add -u
git ls-files -z --others --exclude-standard | { grep -zvE '${REGENERABLE_PATTERN}' || true; } > "$scratch/untracked"
if [ -s "$scratch/untracked" ]; then
	GIT_LITERAL_PATHSPECS=1 git add --pathspec-from-file="$scratch/untracked" --pathspec-file-nul
fi
tree=$(git write-tree)
if [ -n "$head" ] && [ "$tree" = "$(git rev-parse "$head^{tree}")" ]; then
	# A clean tree may still hold commits no remote has: those are saved as they are.
	if [ -n "$(git branch -r --contains "$head" 2>/dev/null)" ]; then exit 0; fi
	echo "commit $head"
	push "$head"
	echo pushed
	exit 0
fi
export GIT_AUTHOR_NAME="$(git config user.name || echo '${BOT_NAME}')"
export GIT_AUTHOR_EMAIL="$(git config user.email || echo '${BOT_EMAIL}')"
export GIT_COMMITTER_NAME="$GIT_AUTHOR_NAME" GIT_COMMITTER_EMAIL="$GIT_AUTHOR_EMAIL"
if [ -n "$head" ]; then
	commit=$(git commit-tree "$tree" -p "$head" -m "$message")
else
	commit=$(git commit-tree "$tree" -m "$message")
fi
echo "commit $commit"
push "$commit"
echo pushed`;
}

const CHECKPOINT_SCRIPT = checkpointScript(WORKSPACE_ROOT);

const READ_SCRIPT = `[ -f "$1" ] || exit 3
exec cat -- "$1"`;

const WRITE_SCRIPT = `set -euo pipefail
mkdir -p -- "$(dirname -- "$1")"
cat > "$1"
if [ -n "$2" ]; then chmod -- "$2" "$1"; fi`;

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
const ptyStateDirectory = (session) => `${PTY_STATE_ROOT}/${session}`;

// Runs under script(1)'s pseudo-terminal: records which terminal it got (for
// resize and hangup), applies the size, then becomes the requested command.
// Its inputs are the environment the outer script exports, never spliced in.
const PTY_INNER_SCRIPT = `mkdir -p -- "$YTIMESY_PTY_DIR" && tty > "$YTIMESY_PTY_DIR/tty"
stty cols "$YTIMESY_PTY_COLS" rows "$YTIMESY_PTY_ROWS" 2>/dev/null
cd -- "$YTIMESY_PTY_CWD" || exit 1
unset YTIMESY_PTY_DIR YTIMESY_PTY_COLS YTIMESY_PTY_ROWS YTIMESY_PTY_CWD
c=$YTIMESY_PTY_COMMAND; unset YTIMESY_PTY_COMMAND
exec bash -lc "$c"`;

// docker exec has no TTY without one on the CLI's own stdin, so script(1)
// makes the pseudo-terminal inside the container (-e: its exit code, -f: no
// output buffering, /dev/null: no typescript file).
const PTY_OUTER_SCRIPT = `export SHELL=/bin/bash YTIMESY_PTY_DIR="$1" YTIMESY_PTY_COLS="$2" YTIMESY_PTY_ROWS="$3" YTIMESY_PTY_CWD="$4" YTIMESY_PTY_COMMAND="$5"
exec script -qefc "$6" /dev/null`;

const PTY_RESIZE_SCRIPT = `tty=$(cat -- "$1/tty" 2>/dev/null) || exit 3
exec stty -F "$tty" cols "$2" rows "$3"`;

const PTY_HANGUP_SCRIPT = `if [ "$2" = hangup ]; then
  tty=$(cat -- "$1/tty" 2>/dev/null) && pkill -HUP -t "\${tty#/dev/}"
fi
rm -rf -- "$1"`;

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

// Pipes stdin and stdout to a port on the container's own loopback, for
// servers that listen on 127.0.0.1 only (a dev server's default, the desktop
// viewer without a credential). Exits non-zero when nothing listens there.
const PORT_RELAY_SCRIPT = `const socket = require("node:net").connect(Number(process.argv[1]), "127.0.0.1");
socket.on("error", (error) => { process.stderr.write(String(error)); process.exit(1); });
socket.on("close", () => process.exit(0));
process.stdin.pipe(socket);
socket.pipe(process.stdout);`;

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

/** Available memory of this host, MiB (null when /proc/meminfo is unreadable). */
export function readHostMemAvailableMiB(readFile = readFileSync) {
	try {
		return parseMemAvailableMiB(readFile("/proc/meminfo", "utf8"));
	} catch {
		return null;
	}
}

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

const failure = (step, result) =>
	new WorkspaceError(result.exitCode === 127 ? 503 : 500, `${step} failed: ${result.stderr.toString().trim().slice(-1000) || `exit ${result.exitCode}`}`);

/** Every workspace on this host; `docker` is dockerCli or a test double with the same answers. */
export function createWorkspaces({
	docker = dockerCli,
	spawnDocker = spawnDockerCli,
	connectTcp = connectTcpSocket,
	runtime,
	capacity,
	image = BASE_IMAGE_TAG,
	diskQuota = false,
	density = DENSITY,
	/** repo-cache.mjs createRepoCache(...), or null: new checkouts then clone from GitHub as before. */
	repoCache = null,
	memoryAvailableMiB = () => readHostMemAvailableMiB(),
	diskFreeMiB = () => readHostDiskFreeMiB(),
	now = Date.now,
}) {
	// A fixed `capacity` caps memory-resident workspaces; admission otherwise follows memory and disk.
	const limits = Number.isFinite(capacity) && capacity > 0 ? { ...density, maxResident: capacity } : density;
	/** When each workspace was last touched by a call (memory only): idle ones are stopped by reapIdle. */
	const activity = new Map();
	const touch = (id) => activity.set(id, now());
	const creating = new Map();
	/** Last checkpoint target per workspace, memory only, for the shutdown checkpoint. */
	const checkpointTargets = new Map();

	const inspect = async (id) => {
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
	};

	const run = async (step, args, options) => {
		const result = await docker(args, options);
		if (result.exitCode !== 0) throw failure(step, result);
		return result;
	};

	const list = async () => {
		const result = await run("docker ps", listArgs(), { timeoutMs: 30_000 });
		return result.stdout.toString().split("\n").filter(isWorkspaceId);
	};

	/** Existing workspaces plus those being made, other than `except`. */
	const usedSlots = async (except) => {
		const existing = new Set(await list());
		for (const id of creating.keys()) existing.add(id);
		existing.delete(except);
		return existing.size;
	};

	/** Workspaces holding memory (running or paused) plus those being made, other than `except`. */
	const residentIds = async (except) => {
		const result = await run("docker ps", residentListArgs(), { timeoutMs: 30_000 });
		const ids = new Set(result.stdout.toString().split("\n").filter(isWorkspaceId));
		for (const id of creating.keys()) ids.add(id);
		ids.delete(except);
		return ids;
	};

	/** How many more workspaces this host may admit now, from its real memory and disk. */
	const freeNow = async (except) =>
		freeSlotsFor({
			density: limits,
			resident: (await residentIds(except)).size,
			total: await usedSlots(except),
			memoryAvailableMiB: memoryAvailableMiB(),
			diskFreeMiB: diskFreeMiB(),
		});

	/** The workspace running again, whatever state it was left in; 404 when it does not exist. */
	const ensureRunning = async (id) => {
		const container = await inspect(id);
		if (!container) throw new WorkspaceError(404, "workspace not found");
		if (container.paused) await run("docker unpause", unpauseArgs(id), { timeoutMs: 60_000 });
		else if (!container.running) await run("docker start", startArgs(id), { timeoutMs: 60_000 });
		return container;
	};

	const claimSlot = async (id) => {
		if ((await freeNow(id)) < 1) throw new WorkspaceError(503, "host full");
		touch(id);
	};

	/** One create (or fork) per id at a time; a second call for the same id waits for the first. */
	const once = (id, start) => {
		const pending = creating.get(id);
		if (pending) return pending;
		const promise = start().finally(() => creating.delete(id));
		creating.set(id, promise);
		return promise;
	};

	const startContainer = async (spec, forkImage) => {
		await run("docker run", createArgs({ ...spec, runtime, diskQuota }, forkImage), { timeoutMs: 10 * 60_000 });
		await run("workspace setup", prepareRootArgs(spec.id), { timeoutMs: 60_000 });
	};

	const create = async (spec) => {
		touch(spec.id);
		if (await inspect(spec.id)) {
			await ensureRunning(spec.id);
			return { id: spec.id, state: "running" };
		}
		return once(spec.id, async () => {
			await claimSlot(spec.id);
			try {
				await startContainer({ ...spec, image: spec.image ?? image });
				if (spec.checkout) {
					// The host's verified copy of the repository, when it has one (any failure: clone from GitHub).
					let mirrored = false;
					if (repoCache) {
						const cached = await repoCache.use(spec.checkout, async (path) => {
							try {
								await run("mirror copy", mirrorCopyArgs(spec.id, path), { timeoutMs: 5 * 60_000 });
							} catch (error) {
								await docker(mirrorRemoveArgs(spec.id), { timeoutMs: 60_000 }).catch(() => {});
								throw error;
							}
						});
						mirrored = cached.outcome !== "fallback";
					}
					try {
						await run("checkout", checkoutArgs(spec.id, spec.checkout, mirrored ? MIRROR_DIRECTORY : ""), {
							input: envOnStdin(gitTokenEnv(spec.checkout.token)),
							timeoutMs: 15 * 60_000,
						});
					} finally {
						if (mirrored) await docker(mirrorRemoveArgs(spec.id), { timeoutMs: 60_000 }).catch(() => {});
					}
				}
			} catch (error) {
				// A half-made workspace would make the retried create look done.
				await docker(removeArgs(spec.id), { timeoutMs: 60_000 });
				throw error;
			}
			return { id: spec.id, state: "running" };
		});
	};

	const exec = async (id, request) => {
		touch(id);
		await ensureRunning(id);
		const started = Date.now();
		const result = await docker(execArgs(id, request), {
			input: envOnStdin(request.env),
			timeoutMs: request.timeoutMs + 30_000,
			maxOutput: MAX_OUTPUT_BYTES,
		});
		// `timeout` exits 124 (or 137 after --kill-after); a command exiting 124 on its own finishes early.
		const timedOut = result.killed || ([124, 137].includes(result.exitCode) && Date.now() - started >= request.timeoutMs);
		return {
			stdout: result.stdout.toString("utf8"),
			stderr: result.stderr.toString("utf8"),
			exitCode: timedOut ? null : result.exitCode,
			timedOut,
			truncated: result.truncated,
		};
	};

	const read = async (id, { path }) => {
		touch(id);
		await ensureRunning(id);
		const result = await docker(readArgs(id, path), { timeoutMs: 120_000, maxOutput: MAX_FILE_BYTES });
		if (result.exitCode === 3) return { base64: null };
		if (result.exitCode !== 0) throw failure("read", result);
		if (result.stdoutTruncated) throw new WorkspaceError(413, "file too large");
		return { base64: result.stdout.toString("base64") };
	};

	const write = async (id, { path, bytes, mode }) => {
		touch(id);
		await ensureRunning(id);
		await run("write", writeArgs(id, path, mode), { input: bytes, timeoutMs: 120_000 });
		return { ok: true };
	};

	const checkpoint = async (id, target) => {
		touch(id);
		await ensureRunning(id);
		checkpointTargets.set(id, target);
		const result = await docker(checkpointArgs(id, target), {
			input: envOnStdin(gitTokenEnv(target.token)),
			timeoutMs: 10 * 60_000,
		});
		const commit = /^commit ([0-9a-f]{40,64})$/m.exec(result.stdout.toString())?.[1] ?? null;
		if (result.exitCode !== 0 && !commit) throw failure("checkpoint", result);
		return { commit, pushed: result.exitCode === 0 && /^pushed$/m.test(result.stdout.toString()) };
	};

	const pause = async (id) => {
		touch(id);
		const container = await inspect(id);
		if (!container) throw new WorkspaceError(404, "workspace not found");
		if (!container.running) await run("docker start", startArgs(id), { timeoutMs: 60_000 });
		if (!container.paused) await run("docker pause", pauseArgs(id), { timeoutMs: 60_000 });
		return { state: "paused" };
	};

	const resume = async (id) => {
		touch(id);
		await ensureRunning(id);
		return { state: "running" };
	};

	const fork = async (id, newId) => {
		if (await inspect(newId)) {
			await ensureRunning(newId);
			return { id: newId, state: "running" };
		}
		const source = await inspect(id);
		if (!source) throw new WorkspaceError(404, "workspace not found");
		return once(newId, async () => {
			await claimSlot(newId);
			const forkImage = forkImageName(newId);
			try {
				await run("docker commit", forkCommitArgs(id, newId, !source.paused), { timeoutMs: 30 * 60_000 });
				await startContainer(
					{ id: newId, cpu: source.cpu, memoryMiB: source.memoryMiB, diskMiB: source.diskMiB, image: forkImage },
					forkImage,
				);
			} catch (error) {
				await docker(removeArgs(newId), { timeoutMs: 60_000 });
				await docker(["image", "rm", "--", forkImage], { timeoutMs: 60_000 });
				throw error;
			}
			// Best effort: a fork without the parent's /tmp still works.
			try {
				const copied = await docker(tmpCopyOutArgs(id), { timeoutMs: 120_000 });
				const packed = copied.exitCode === 0 ? copied.stdout.toString().trim() : "";
				if (packed) await docker(tmpCopyInArgs(newId), { input: packed, timeoutMs: 120_000 });
			} catch {
				// not copied
			}
			return { id: newId, state: "running" };
		});
	};

	/** Keeps a workspace as a template image (replacing the one of that name); the workspace itself carries on. */
	const snapshot = async (id, { name }) => {
		const source = await inspect(id);
		if (!source) throw new WorkspaceError(404, "workspace not found");
		touch(id);
		await run("docker commit", templateCommitArgs(id, name, !source.paused), { timeoutMs: 30 * 60_000 });
		return { name, image: templateImageName(name) };
	};

	const templates = async () => {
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
	};

	const removeTemplate = async (name) => {
		const result = await docker(templateRemoveArgs(name), { timeoutMs: 120_000 });
		if (result.exitCode === 0) return { removed: true };
		if (/no such image/i.test(result.stderr.toString())) return { removed: false };
		throw failure("docker image rm", result);
	};

	const remove = async (id) => {
		const container = await inspect(id);
		checkpointTargets.delete(id);
		if (!container) return { ok: true };
		await run("docker rm", removeArgs(id), { timeoutMs: 120_000 });
		// A fork's image is used by that fork alone; a failure here only leaves disk behind.
		if (container.forkImage) await docker(["image", "rm", "--", container.forkImage], { timeoutMs: 120_000 });
		return { ok: true };
	};

	const describe = async (id) => {
		const container = await inspect(id);
		if (!container) return { id, state: "missing" };
		return { id, state: container.running && !container.paused ? "running" : "paused", cpu: container.cpu, memoryMiB: container.memoryMiB };
	};

	const health = async () => {
		const resident = (await residentIds()).size;
		const total = await usedSlots();
		const freeSlots = await freeNow();
		return {
			workspaces: resident,
			stopped: Math.max(0, total - resident),
			capacity: resident + freeSlots,
			freeSlots,
			memoryAvailableMiB: memoryAvailableMiB(),
			runtime,
			// The templates this host can start chats from (the edge prefers such a host).
			templates: (await templates().catch(() => [])).map((template) => template.name),
		};
	};

	/**
	 * Stops the memory-resident workspaces nobody touched for the idle age (sooner under memory
	 * pressure), never a busy one. A stopped workspace keeps its disk; the next call starts it.
	 */
	const reapIdle = async () => {
		const ids = [...(await residentIds())].filter((id) => !creating.has(id));
		if (!ids.length) return { stopped: [] };
		// First seen counts as just touched (an agent restart must not stop everything at once).
		for (const id of ids) if (!activity.has(id)) touch(id);
		const cpu = new Map();
		const stats = await docker(statsArgs(), { timeoutMs: 30_000 });
		if (stats.exitCode === 0)
			for (const line of stats.stdout.toString().split("\n")) {
				const [name, percent] = line.trim().split(/\s+/);
				if (name?.startsWith(CONTAINER_PREFIX)) cpu.set(name.slice(CONTAINER_PREFIX.length), parseCpuPercent(percent));
			}
		for (const [id, percent] of cpu) if (percent >= limits.busyCpuPercent) touch(id);
		const stop = idleToStop({ density: limits, ids, activity, cpu, now: now(), memoryAvailableMiB: memoryAvailableMiB() });
		const stopped = [];
		for (const id of stop) {
			try {
				// A paused container is thawed first (docker stop on a frozen one is refused on older engines).
				await docker(unpauseArgs(id), { timeoutMs: 30_000 });
				await run("docker stop", stopArgs(id), { timeoutMs: 90_000 });
				stopped.push(id);
			} catch {
				// Left running; the next pass tries again.
			}
		}
		return { stopped };
	};

	/** Checkpoints every workspace that was given a remote; failures are reported, never thrown. */
	const checkpointAll = async () =>
		Promise.all(
			[...checkpointTargets].map(async ([id, target]) => {
				try {
					return { id, ...(await checkpoint(id, target)) };
				} catch (error) {
					return { id, error: error.message };
				}
			}),
		);

	/**
	 * A pseudo-terminal in the workspace. `output` carries the terminal's bytes
	 * (and the docker CLI's own errors); `exited` settles with the exit code
	 * (null when killed). `close` hangs the terminal up inside the container.
	 */
	const openPty = async (id, request) => {
		touch(id);
		await ensureRunning(id);
		const child = spawnDocker(ptyArgs(id, request));
		child.stdin.on("error", () => {});
		child.stderr.pipe(child.stdout, { end: false });
		let finished = false;
		const exited = new Promise((resolve) => {
			const finish = (code) => {
				finished = true;
				resolve(code);
			};
			child.once("error", () => finish(null));
			child.once("close", finish);
		});
		let closed = false;
		return {
			output: child.stdout,
			exited,
			write: (bytes) => {
				if (!closed) child.stdin.write(bytes);
			},
			// A resize before the shell recorded its terminal is dropped; the next one applies.
			resize: async (cols, rows) => {
				await docker(ptyResizeArgs(id, request.session, cols, rows), { timeoutMs: 15_000 });
			},
			close: async () => {
				if (closed) return;
				closed = true;
				// An exited PTY's device may already belong to the next session.
				try {
					await docker(ptyHangupArgs(id, request.session, !finished), { timeoutMs: 15_000 });
				} finally {
					child.stdin.end();
					child.kill();
				}
			},
		};
	};

	const relayToLoopback = (id, port) => {
		const child = spawnDocker(portRelayArgs(id, port));
		child.stdin.on("error", () => {});
		const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
		stream.on("close", () => child.kill());
		return stream;
	};

	/**
	 * A byte stream to `port` in the workspace: its address on the Docker
	 * network, or (when nothing listens there) its own loopback through a relay
	 * inside it. Never the host's loopback.
	 */
	const connectPort = async (id, port) => {
		touch(id);
		if (!isProxyPort(port)) throw invalid("port must be 80, 443 or in [1024, 65535]");
		await ensureRunning(id);
		const inspected = await run("docker inspect", containerAddressArgs(id), { timeoutMs: 30_000 });
		const address = containerAddress(inspected.stdout.toString());
		if (!address) throw new WorkspaceError(502, "the workspace has no network address");
		return new Promise((resolve, reject) => {
			const socket = connectTcp(port, address);
			socket.once("connect", () => {
				socket.removeAllListeners("error");
				resolve(socket);
			});
			socket.once("error", (error) => {
				socket.destroy?.();
				if (error?.code === "ECONNREFUSED") resolve(relayToLoopback(id, port));
				else reject(new WorkspaceError(502, `the workspace port could not be reached (${error?.code ?? error?.message})`));
			});
		});
	};

	return { create, exec, read, write, checkpoint, pause, resume, fork, snapshot, templates, removeTemplate, remove, describe, health, reapIdle, checkpointAll, openPty, connectPort };
}
