// Workspaces on this host. createWorkspaces owns what is the same whatever runs
// a machine: admission by real memory and disk, once-per-id creation, idle
// reaping, checkpoint targets and the repository cache. A Backend
// (backend.mjs) does the running: docker.mjs (containers under runc or gVisor)
// today. Everything the module exported before the split is still exported
// here (workspace-common.mjs: limits, request checks, in-machine scripts;
// docker.mjs: argv builders, the docker CLI wrappers and the Docker backend).
import { connect as connectTcpSocket } from "node:net";
import { Duplex } from "node:stream";
import { assertBackend } from "./backend.mjs";
import { DENSITY, freeSlotsFor, idleToStop, idleToTrim } from "./density.mjs";
import { createDockerBackend, dockerCli, spawnDockerCli } from "./docker.mjs";
import {
	WorkspaceError,
	failure,
	invalid,
	isProxyPort,
	readHostMemAvailableMiB,
} from "./workspace-common.mjs";

export * from "./workspace-common.mjs";
export * from "./docker.mjs";

/**
 * Every workspace on this host. `backend` is a Backend (backend.mjs); without
 * one, the Docker backend is built from `docker` (dockerCli or a test double
 * with the same answers), `spawnDocker`, `runtime` and `diskQuota`.
 */
export function createWorkspaces({
	backend: given,
	docker = dockerCli,
	spawnDocker = spawnDockerCli,
	connectTcp = connectTcpSocket,
	runtime,
	capacity,
	image,
	diskQuota = false,
	density = DENSITY,
	/** repo-cache.mjs createRepoCache(...), or null: new checkouts then clone from GitHub as before. */
	repoCache = null,
	/** Overrides how much memory admission sees (tests); by default the backend's own view, else the host's MemAvailable. */
	memoryAvailableMiB: memoryOverride,
	diskFreeMiB,
	now = Date.now,
}) {
	const backend = given ? assertBackend(given) : createDockerBackend({ docker, spawnDocker, runtime, diskQuota });
	const defaultImage = image ?? backend.defaultImage;
	/**
	 * Memory as admission sees it: a backend that reserves whole machines (Firecracker huge pages) reports its pool
	 * and a machine's full size, and the headroom reserve is added so the shared formula yields pool / machine size.
	 */
	const memoryView = () => {
		if (memoryOverride) return { available: memoryOverride(), perWorkspaceMiB: undefined };
		const own = backend.memoryAdmission?.();
		// `host` is the real MemAvailable the reaper reads for pressure (a backend that admits by reservation reports it, so
		// admission and the reaper act on the same signal); without one the admission figure is the pressure figure.
		if (own) return { available: own.availableMiB + density.minHeadroomMiB, perWorkspaceMiB: own.perWorkspaceMiB, host: own.hostAvailableMiB, shedBelowMiB: own.shedBelowMiB };
		return { available: readHostMemAvailableMiB(), perWorkspaceMiB: undefined };
	};
	const memoryAvailableMiB = () => memoryView().available;
	/** The memory figure the reaper compares with its pressure mark: the host's real one when the backend gives it. */
	const pressureView = () => {
		const view = memoryView();
		return { available: view.host ?? view.available, shedBelowMiB: view.shedBelowMiB };
	};
	const freeDisk = diskFreeMiB ?? (() => backend.diskFreeMiB());
	// A fixed `capacity` caps memory-resident workspaces; admission otherwise follows memory and disk.
	const baseLimits = Number.isFinite(capacity) && capacity > 0 ? { ...density, maxResident: capacity } : density;
	// What a new workspace is expected to hold: its whole size when the backend reserves whole machines.
	const limits =
		backend.memoryAdmission && !memoryOverride
			? (({ perWorkspaceMiB, maxResident }) => ({
					...baseLimits,
					newWorkspaceMiB: perWorkspaceMiB,
					// Memory governs a backend that admits by reservation: its ceiling replaces the default resident cap (written for
					// 64 GiB hosts) unless a fixed `capacity` was set.
					...(maxResident && !(Number.isFinite(capacity) && capacity > 0) ? { maxResident: Math.max(baseLimits.maxResident, maxResident) } : {}),
				}))(backend.memoryAdmission())
			: baseLimits;
	/** Machines trimmed since they were last touched (memory only): a pass does not trim the same idle one again. */
	const trimmed = new Set();
	/** When each workspace was last touched by a call (memory only): idle ones are stopped by reapIdle. */
	const activity = new Map();
	const touch = (id) => {
		activity.set(id, now());
		trimmed.delete(id);
	};
	const creating = new Map();
	/** Last checkpoint target per workspace, memory only, for the shutdown checkpoint. */
	const checkpointTargets = new Map();

	/** Existing workspaces plus those being made, other than `except`. */
	const usedSlots = async (except) => {
		const existing = new Set(await backend.listIds());
		for (const id of creating.keys()) existing.add(id);
		existing.delete(except);
		return existing.size;
	};

	/** Workspaces holding memory (running or paused) plus those being made, other than `except`. */
	const residentIds = async (except) => {
		const ids = new Set(await backend.residentIds());
		for (const id of creating.keys()) ids.add(id);
		ids.delete(except);
		return ids;
	};

	/**
	 * Set when the host is about to be taken away (a spot interruption, or EC2's rebalance recommendation before it):
	 * it admits nothing new and says so in its health and heartbeat, so placement sends new work elsewhere. The workspaces
	 * it holds keep working until it exits.
	 */
	let drainingReason = null;
	const setDraining = (reason = "draining") => {
		// The first reason stands, except that a real drain replaces a mere agent restart.
		if (drainingReason === null || drainingReason === "restart") drainingReason = reason;
	};

	/** How many more workspaces this host may admit now, from its real memory and disk. */
	const freeNow = async (except) => {
		if (drainingReason) return 0;
		return freeSlotsFor({
			density: limits,
			resident: (await residentIds(except)).size,
			total: await usedSlots(except),
			memoryAvailableMiB: memoryAvailableMiB(),
			diskFreeMiB: freeDisk(),
		});
	};

	/** The workspace running again, whatever state it was left in; 404 when it does not exist. */
	const ensureRunning = async (id) => {
		const machine = await backend.inspect(id);
		if (!machine) throw new WorkspaceError(404, "workspace not found");
		// A machine whose memory was handed back (reclaim) gets it again before the call uses it.
		await backend.prepareUse?.(id);
		if (machine.paused) await backend.unpause(id);
		else if (!machine.running) await backend.start(id);
		return machine;
	};

	const claimSlot = async (id) => {
		if ((await freeNow(id)) < 1) {
			if (drainingReason) throw new WorkspaceError(503, "host draining");
			backend.noteAdmissionRefusal?.();
			throw new WorkspaceError(503, "host full");
		}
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

	const create = async (spec) => {
		touch(spec.id);
		if (await backend.inspect(spec.id)) {
			await ensureRunning(spec.id);
			return { id: spec.id, state: "running" };
		}
		return once(spec.id, async () => {
			await claimSlot(spec.id);
			try {
				await backend.create({ ...spec, image: spec.image ?? defaultImage });
				if (spec.checkout) {
					// The host's verified copy of the repository, when it has one (any failure: clone from GitHub).
					let mirrored = false;
					if (repoCache) {
						const cached = await repoCache.use(spec.checkout, async (path) => {
							try {
								await backend.copyMirrorIn(spec.id, path);
							} catch (error) {
								await backend.removeMirror(spec.id);
								throw error;
							}
						});
						mirrored = cached.outcome !== "fallback";
					}
					try {
						await backend.checkout(spec.id, spec.checkout, { mirrored });
					} finally {
						if (mirrored) await backend.removeMirror(spec.id);
					}
				}
			} catch (error) {
				// A half-made workspace would make the retried create look done.
				await backend.remove(spec.id, { timeoutMs: 60_000 }).catch(() => {});
				throw error;
			}
			return { id: spec.id, state: "running" };
		});
	};

	const exec = async (id, request) => {
		touch(id);
		await ensureRunning(id);
		const started = Date.now();
		const result = await backend.exec(id, request);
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
		const result = await backend.readFile(id, path);
		if (result.exitCode === 3) return { base64: null };
		if (result.exitCode !== 0) throw failure("read", result);
		if (result.stdoutTruncated) throw new WorkspaceError(413, "file too large");
		return { base64: result.stdout.toString("base64") };
	};

	const write = async (id, file) => {
		touch(id);
		await ensureRunning(id);
		await backend.writeFile(id, file);
		return { ok: true };
	};

	const checkpoint = async (id, target) => {
		touch(id);
		await ensureRunning(id);
		checkpointTargets.set(id, target);
		const result = await backend.checkpoint(id, target);
		const commit = /^commit ([0-9a-f]{40,64})$/m.exec(result.stdout.toString())?.[1] ?? null;
		if (result.exitCode !== 0 && !commit) throw failure("checkpoint", result);
		return { commit, pushed: result.exitCode === 0 && /^pushed$/m.test(result.stdout.toString()) };
	};

	const pause = async (id) => {
		touch(id);
		const machine = await backend.inspect(id);
		if (!machine) throw new WorkspaceError(404, "workspace not found");
		if (!machine.running) await backend.start(id);
		if (!machine.paused) await backend.pause(id);
		return { state: "paused" };
	};

	const resume = async (id) => {
		touch(id);
		await ensureRunning(id);
		return { state: "running" };
	};

	const fork = async (id, newId) => {
		if (await backend.inspect(newId)) {
			await ensureRunning(newId);
			return { id: newId, state: "running" };
		}
		const source = await backend.inspect(id);
		if (!source) throw new WorkspaceError(404, "workspace not found");
		return once(newId, async () => {
			await claimSlot(newId);
			let forkImage;
			try {
				// A paused parent is already frozen; only a running one needs pausing for a consistent copy.
				forkImage = await backend.commitFork(id, newId, { pauseFirst: !source.paused });
				await backend.create({ id: newId, cpu: source.cpu, memoryMiB: source.memoryMiB, diskMiB: source.diskMiB, image: forkImage }, forkImage);
			} catch (error) {
				await backend.remove(newId, { timeoutMs: 60_000 }).catch(() => {});
				if (forkImage) await backend.removeImage(forkImage, { timeoutMs: 60_000 }).catch(() => {});
				throw error;
			}
			// Best effort: a fork without the parent's /tmp still works.
			try {
				await backend.copyScratch(id, newId);
			} catch {
				// not copied
			}
			return { id: newId, state: "running" };
		});
	};

	/** Keeps a workspace as a template image (replacing the one of that name); the workspace itself carries on. */
	const snapshot = async (id, { name }) => {
		const source = await backend.inspect(id);
		if (!source) throw new WorkspaceError(404, "workspace not found");
		touch(id);
		const templateImage = await backend.commitTemplate(id, name, { pauseFirst: !source.paused });
		return { name, image: templateImage };
	};

	const templates = () => backend.templates();

	const removeTemplate = async (name) => ({ removed: await backend.removeTemplate(name) });

	const remove = async (id) => {
		const machine = await backend.inspect(id);
		checkpointTargets.delete(id);
		if (!machine) return { ok: true };
		await backend.remove(id);
		// A fork's image is used by that fork alone; a failure here only leaves disk behind.
		if (machine.forkImage) await backend.removeImage(machine.forkImage);
		return { ok: true };
	};

	const describe = async (id) => {
		const machine = await backend.inspect(id);
		if (!machine) return { id, state: "missing" };
		return { id, state: machine.running && !machine.paused ? "running" : "paused", cpu: machine.cpu, memoryMiB: machine.memoryMiB };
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
			// Only a draining host says so; a healthy host's answer is unchanged.
			...(drainingReason ? { draining: true } : {}),
			// Back in seconds with all its room: the scaler must not order a replacement for it.
			...(drainingReason === "restart" ? { restarting: true } : {}),
			memoryAvailableMiB: memoryAvailableMiB(),
			runtime: backend.runtime,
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
		const cpu = await backend.cpuPercentages();
		for (const [id, percent] of cpu) if (percent >= limits.busyCpuPercent) touch(id);
		const pressure = pressureView();
		// Under a backend's own pressure mark (Firecracker: shed a little before admission refuses) the reaper's mark follows it.
		const reaperLimits = pressure.shedBelowMiB ? { ...limits, pressureHeadroomMiB: pressure.shedBelowMiB } : limits;
		const stop = idleToStop({ density: reaperLimits, ids, activity, cpu, now: now(), memoryAvailableMiB: pressure.available });
		const stopped = [];
		for (const id of stop) {
			try {
				// A paused machine is thawed first (stopping a frozen one is refused on older engines).
				await backend.unpause(id, { timeoutMs: 30_000 }).catch(() => {});
				await backend.stop(id);
				stopped.push(id);
			} catch {
				// Left running; the next pass tries again.
			}
		}
		// The idle ones that stay running give back what they can (a backend with a balloon: Firecracker).
		if (backend.reclaim) {
			for (const id of idleToTrim({ density: limits, ids, activity, cpu, now: now(), trimmed, stopping: stopped })) {
				trimmed.add(id);
				await backend.reclaim(id).catch(() => {});
			}
		}
		return { stopped };
	};

	/**
	 * Checkpoints every workspace that was given a remote; failures are reported, never thrown. Built for a host that is
	 * about to disappear (a spot reclaim leaves two minutes): at most `concurrency` pushes at once (a 390-workspace host
	 * must not start 390), machines that are running first (they hold a turn's unsaved work) and then the most recently
	 * used, each push limited to `perWorkspaceMs`, and the whole pass to `deadlineMs`. Every target is accounted for in
	 * the answer: a result, an error, or `skipped: "deadline"` for one never started.
	 */
	const checkpointAll = async ({ concurrency = 32, deadlineMs = 100_000, perWorkspaceMs = 40_000 } = {}) => {
		const resident = await residentIds().catch(() => new Set());
		const queue = [...checkpointTargets].sort(
			([a], [b]) => Number(resident.has(b)) - Number(resident.has(a)) || (activity.get(b) ?? 0) - (activity.get(a) ?? 0),
		);
		const results = [];
		const inFlight = new Set();
		let next = 0;
		let expired = false;
		const limited = (id, work) =>
			new Promise((resolve, reject) => {
				const timer = setTimeout(() => reject(new Error(`checkpoint timed out after ${perWorkspaceMs} ms`)), perWorkspaceMs);
				work.then(
					(value) => (clearTimeout(timer), resolve(value)),
					(error) => (clearTimeout(timer), reject(error)),
				);
			});
		const worker = async () => {
			while (!expired && next < queue.length) {
				const [id, target] = queue[next++];
				inFlight.add(id);
				try {
					results.push({ id, ...(await limited(id, checkpoint(id, target))) });
				} catch (error) {
					results.push({ id, error: error.message });
				} finally {
					inFlight.delete(id);
				}
			}
		};
		let deadline;
		await Promise.race([
			Promise.all(Array.from({ length: Math.min(Math.max(1, concurrency), queue.length) }, worker)),
			new Promise((resolve) => {
				deadline = setTimeout(() => {
					expired = true;
					resolve();
				}, deadlineMs);
			}),
		]);
		clearTimeout(deadline);
		for (const id of inFlight) results.push({ id, error: "deadline" });
		for (; next < queue.length; next++) results.push({ id: queue[next][0], skipped: "deadline" });
		return results;
	};

	/**
	 * A pseudo-terminal in the workspace. `output` carries the terminal's bytes
	 * (and the backend's own errors); `exited` settles with the exit code
	 * (null when killed). `close` hangs the terminal up inside the machine.
	 */
	const openPty = async (id, request) => {
		touch(id);
		await ensureRunning(id);
		const child = backend.spawnPty(id, request);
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
				await backend.resizePty(id, request.session, cols, rows);
			},
			close: async () => {
				if (closed) return;
				closed = true;
				// An exited PTY's device may already belong to the next session.
				try {
					await backend.hangupPty(id, request.session, !finished);
				} finally {
					child.stdin.end();
					child.kill();
				}
			},
		};
	};

	const relayToLoopback = (id, port) => {
		const child = backend.spawnRelay(id, port);
		child.stdin.on("error", () => {});
		const stream = Duplex.from({ readable: child.stdout, writable: child.stdin });
		stream.on("close", () => child.kill());
		return stream;
	};

	/**
	 * A byte stream to `port` in the workspace: its address on the runtime's
	 * network, or (when nothing listens there) its own loopback through a relay
	 * inside it. Never the host's loopback.
	 */
	const connectPort = async (id, port) => {
		touch(id);
		if (!isProxyPort(port)) throw invalid("port must be 80, 443 or in [1024, 65535]");
		await ensureRunning(id);
		const address = await backend.address(id);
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

	return { create, exec, read, write, checkpoint, pause, resume, fork, snapshot, templates, removeTemplate, remove, describe, health, reapIdle, checkpointAll, setDraining, isDraining: () => drainingReason !== null, openPty, connectPort };
}
