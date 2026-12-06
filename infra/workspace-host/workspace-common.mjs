// Everything about a workspace that does not depend on how it is run: the
// protocol's limits and request checks, and the constant scripts that run
// inside a machine (user input reaches them only as positional arguments ($1,
// $2, …) or on stdin; secrets travel on stdin, so they never appear in a
// process list or on disk). Every backend (backend.mjs) uses these.
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { posix } from "node:path";
import { parseMemAvailableMiB } from "./density.mjs";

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
export const BOT_NAME = "ytimesy-agent[bot]";
export const BOT_EMAIL = "328807657+ytimesy-agent[bot]@users.noreply.github.com";

export class WorkspaceError extends Error {
	constructor(status, message) {
		super(message);
		this.status = status;
	}
}

export const invalid = (message) => new WorkspaceError(400, message);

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

/** floor((host memory - the host reserve) / a workspace's 8 GiB): memory is never overcommitted (a workspace may use all of its limit). */
export function defaultCapacity(totalMemoryBytes) {
	const usable = totalMemoryBytes - HOST_RESERVED_MEMORY_MIB * 1024 * 1024;
	return Math.max(1, Math.floor(usable / (DEFAULT_WORKSPACE.memoryMiB * 1024 * 1024)));
}


export const isGitUrl = (url) => typeof url === "string" && url.length <= 2048 && /^(https:\/\/|file:\/\/\/)[^\s\0]+$/.test(url);
export const isGitRef = (ref) =>
	typeof ref === "string" && /^(?!-)[A-Za-z0-9._/-]{1,255}$/.test(ref) && !ref.includes("..") && !ref.includes("//");
export const isToken = (token) => typeof token === "string" && token.length > 0 && token.length <= 4096 && !/[\0\r\n]/.test(token);
export const isImage = (image) => typeof image === "string" && /^[A-Za-z0-9][A-Za-z0-9._/:@-]{0,254}$/.test(image);
const isEnvName = (name) => /^[A-Za-z_][A-Za-z0-9_]*$/.test(name);
export const positiveInteger = (value, max) => Number.isInteger(value) && value > 0 && value <= max;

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

export const READ_STDIN_ENV = `while IFS= read -r -d '' pair; do export "$pair"; done`;

export const EXEC_SCRIPT = `${READ_STDIN_ENV}; cd -- "$2" || exit 1; exec bash -lc "$1"`;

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

export const CHECKOUT_SCRIPT = checkoutScript(WORKSPACE_ROOT);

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

export const CHECKPOINT_SCRIPT = checkpointScript(WORKSPACE_ROOT);

export const READ_SCRIPT = `[ -f "$1" ] || exit 3
exec cat -- "$1"`;

export const WRITE_SCRIPT = `set -euo pipefail
mkdir -p -- "$(dirname -- "$1")"
cat > "$1"
if [ -n "$2" ]; then chmod -- "$2" "$1"; fi`;

export const ptyStateDirectory = (session) => `${PTY_STATE_ROOT}/${session}`;

// Runs under script(1)'s pseudo-terminal: records which terminal it got (for
// resize and hangup), applies the size, then becomes the requested command.
// Its inputs are the environment the outer script exports, never spliced in.
export const PTY_INNER_SCRIPT = `mkdir -p -- "$YTIMESY_PTY_DIR" && tty > "$YTIMESY_PTY_DIR/tty"
stty cols "$YTIMESY_PTY_COLS" rows "$YTIMESY_PTY_ROWS" 2>/dev/null
cd -- "$YTIMESY_PTY_CWD" || exit 1
unset YTIMESY_PTY_DIR YTIMESY_PTY_COLS YTIMESY_PTY_ROWS YTIMESY_PTY_CWD
c=$YTIMESY_PTY_COMMAND; unset YTIMESY_PTY_COMMAND
exec bash -lc "$c"`;

// docker exec has no TTY without one on the CLI's own stdin, so script(1)
// makes the pseudo-terminal inside the container (-e: its exit code, -f: no
// output buffering, /dev/null: no typescript file).
export const PTY_OUTER_SCRIPT = `export SHELL=/bin/bash YTIMESY_PTY_DIR="$1" YTIMESY_PTY_COLS="$2" YTIMESY_PTY_ROWS="$3" YTIMESY_PTY_CWD="$4" YTIMESY_PTY_COMMAND="$5"
exec script -qefc "$6" /dev/null`;

export const PTY_RESIZE_SCRIPT = `tty=$(cat -- "$1/tty" 2>/dev/null) || exit 3
exec stty -F "$tty" cols "$2" rows "$3"`;

export const PTY_HANGUP_SCRIPT = `if [ "$2" = hangup ]; then
  tty=$(cat -- "$1/tty" 2>/dev/null) && pkill -HUP -t "\${tty#/dev/}"
fi
rm -rf -- "$1"`;


// Pipes stdin and stdout to a port on the container's own loopback, for
// servers that listen on 127.0.0.1 only (a dev server's default, the desktop
// viewer without a credential). Exits non-zero when nothing listens there.
export const PORT_RELAY_SCRIPT = `const socket = require("node:net").connect(Number(process.argv[1]), "127.0.0.1");
socket.on("error", (error) => { process.stderr.write(String(error)); process.exit(1); });
socket.on("close", () => process.exit(0));
process.stdin.pipe(socket);
socket.pipe(process.stdout);`;

/** Available memory of this host, MiB (null when /proc/meminfo is unreadable). */
export function readHostMemAvailableMiB(readFile = readFileSync) {
	try {
		return parseMemAvailableMiB(readFile("/proc/meminfo", "utf8"));
	} catch {
		return null;
	}
}

export const failure = (step, result) =>
	new WorkspaceError(result.exitCode === 127 ? 503 : 500, `${step} failed: ${result.stderr.toString().trim().slice(-1000) || `exit ${result.exitCode}`}`);
