// The seam between the host agent's logic and the thing that actually runs a
// workspace. createWorkspaces (workspaces.mjs) owns admission, idle reaping,
// once-per-id creation, checkpoint targets and the repository cache; a Backend
// owns one runtime's way of making, running and copying a machine. docker.mjs
// is today's backend (containers under runc or gVisor); a Firecracker backend
// is another implementation of the same contract.
//
// Conventions every method follows:
//
// - `id` and `newId` are workspace ids (^[a-z0-9-]{8,64}$); `name` is a
//   template name with the same shape. The backend maps them to its own names.
// - A method that fails throws a WorkspaceError (status 500, or 503 when the
//   runtime itself could not start): its message names the step. "Best effort"
//   methods never throw.
// - Commands run as the agent user, in a login bash, with the request's env
//   exported first (Backend scripts live in workspace-common.mjs and are the
//   same for every backend: exit code 3 from readFile means "no such file";
//   exec's timeout is enforced inside the machine).
// - Secrets (git tokens, exec env) reach a machine on stdin or a private
//   channel, never in a process list or on disk.

/**
 * What a command, a read or a checkpoint returns: the machine's own answer.
 * `killed` is true when the backend had to kill the command at its deadline.
 * Output beyond the request's limit is dropped and flagged, never a failure.
 *
 * @typedef {object} RawResult
 * @property {Buffer} stdout
 * @property {Buffer} stderr
 * @property {number | null} exitCode
 * @property {boolean} killed
 * @property {boolean} truncated      stdout or stderr was cut
 * @property {boolean} stdoutTruncated
 */

/**
 * A machine as the backend reports it.
 *
 * @typedef {object} MachineInfo
 * @property {string} id
 * @property {boolean} running    started and not frozen
 * @property {boolean} paused     frozen, memory kept
 * @property {number} cpu
 * @property {number} memoryMiB
 * @property {number} diskMiB
 * @property {string | null} forkImage  the image this machine was made from when it is a fork (removed with it)
 */

/**
 * A streaming process in a machine (a terminal, a port relay): the subset of
 * a child process the host uses. `stdout` carries the bytes, `stdin` takes
 * the input, `kill()` ends it; a terminal's child also emits `error` and
 * `close` (with the exit code).
 *
 * @typedef {object} StreamingChild
 * @property {import("node:stream").Writable} stdin
 * @property {import("node:stream").Readable} stdout
 * @property {import("node:stream").Readable} [stderr]
 * @property {(signal?: string) => void} kill
 * @property {(event: string, listener: (...args: any[]) => void) => unknown} once
 */

/**
 * @typedef {object} Backend
 *
 * @property {string} kind        "docker" or "firecracker"
 * @property {string} runtime     reported as `runtime` in /health ("runc", "runsc", "firecracker")
 * @property {string} defaultImage  what a create without `image` starts from
 * @property {() => number | null} diskFreeMiB  free disk where this runtime keeps machines; null when unknown
 *
 * Lifecycle
 * @property {(id: string) => Promise<MachineInfo | null>} inspect  null when the machine does not exist
 * @property {() => Promise<string[]>} listIds      every machine, stopped ones included
 * @property {() => Promise<string[]>} residentIds  machines holding memory (running or paused)
 * @property {(spec: {id: string, cpu: number, memoryMiB: number, diskMiB: number, image: string}, forkImage?: string) => Promise<void>} create
 *   a running machine ready for the agent (its /workspace owned by the agent user); `forkImage` marks it a fork
 * @property {(id: string) => Promise<void>} start
 * @property {(id: string) => Promise<void>} stop      keeps the disk
 * @property {(id: string) => Promise<void>} pause
 * @property {(id: string) => Promise<void>} unpause
 * @property {(id: string) => Promise<void>} remove    the machine and its disk, forced
 * @property {(image: string) => Promise<void>} removeImage  best effort, never throws
 *
 * Work in a machine
 * @property {(id: string, request: {command: string, cwd: string, timeoutMs: number, env: Record<string, string>}) => Promise<RawResult>} exec
 * @property {(id: string, path: string) => Promise<RawResult>} readFile  exit code 3: no such file
 * @property {(id: string, file: {path: string, bytes: Buffer, mode?: number}) => Promise<void>} writeFile
 * @property {(id: string, checkout: {url: string, ref: string, token?: string, wipRef?: string}, options: {mirrored: boolean}) => Promise<void>} checkout
 *   `mirrored`: a copy made with copyMirrorIn is there to fetch from
 * @property {(id: string, target: {remote: string, ref: string, token?: string, message: string}) => Promise<RawResult>} checkpoint
 *   prints `commit <sha>` and `pushed` lines (workspace-common.mjs checkpointScript)
 * @property {(id: string, hostPath: string) => Promise<void>} copyMirrorIn  the host directory's contents into the machine
 * @property {(id: string) => Promise<void>} removeMirror  best effort, never throws
 * @property {(fromId: string, toId: string) => Promise<void>} copyScratch  the scratch directory (/tmp) of one machine into another
 *
 * Copies and templates
 * @property {(id: string, newId: string, options: {pauseFirst: boolean}) => Promise<string>} commitFork
 *   captures the machine as an image for a fork; returns the image name to give create
 * @property {(id: string, name: string, options: {pauseFirst: boolean}) => Promise<string>} commitTemplate
 *   keeps the machine as a named template (replacing one of that name); returns the image name
 * @property {() => Promise<{name: string, size: string, createdAt: string}[]>} templates
 * @property {(name: string) => Promise<boolean>} removeTemplate  false when there was none
 *
 * Observation
 * @property {() => Promise<Map<string, number>>} cpuPercentages  workspace id to CPU percent now; empty when unknown
 *
 * Streams
 * @property {(id: string, request: {session: string, cols: number, rows: number, cwd: string, command: string}) => StreamingChild} spawnPty
 * @property {(id: string, session: string, cols: number, rows: number) => Promise<void>} resizePty
 * @property {(id: string, session: string, running: boolean) => Promise<void>} hangupPty  ends the terminal's processes; `running` false only cleans up
 * @property {(id: string) => Promise<string | null>} address  an IPv4 address the host can connect to; null when none
 * @property {(id: string, port: number) => StreamingChild} spawnRelay  pipes stdin/stdout to the machine's own 127.0.0.1:port
 */

/** Every method (and member) a backend must have; assertBackend checks them. */
export const BACKEND_METHODS = [
	"inspect",
	"listIds",
	"residentIds",
	"create",
	"start",
	"stop",
	"pause",
	"unpause",
	"remove",
	"removeImage",
	"exec",
	"readFile",
	"writeFile",
	"checkout",
	"checkpoint",
	"copyMirrorIn",
	"removeMirror",
	"copyScratch",
	"commitFork",
	"commitTemplate",
	"templates",
	"removeTemplate",
	"cpuPercentages",
	"spawnPty",
	"resizePty",
	"hangupPty",
	"address",
	"spawnRelay",
	"diskFreeMiB",
];

/** Throws unless `backend` has every member of the contract; returns it. */
export function assertBackend(backend) {
	if (!backend || typeof backend !== "object") throw new TypeError("a workspace backend is required");
	for (const name of ["kind", "runtime", "defaultImage"])
		if (typeof backend[name] !== "string" || backend[name].length === 0) throw new TypeError(`workspace backend lacks ${name}`);
	for (const method of BACKEND_METHODS) if (typeof backend[method] !== "function") throw new TypeError(`workspace backend lacks ${method}()`);
	return backend;
}

export const BACKEND_KINDS = ["docker", "firecracker"];

/** The runtime this host runs workspaces on (WORKSPACE_HOST_RUNTIME, docker by default). */
export function backendKind(env = process.env) {
	const kind = (env.WORKSPACE_HOST_RUNTIME ?? "").trim() || "docker";
	if (!BACKEND_KINDS.includes(kind)) throw new Error(`WORKSPACE_HOST_RUNTIME must be one of ${BACKEND_KINDS.join(", ")} (got "${kind}")`);
	return kind;
}
