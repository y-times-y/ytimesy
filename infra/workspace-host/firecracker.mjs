// Workspaces as Firecracker microVMs: the Backend (backend.mjs) for a host that runs them instead of
// containers. One VM per workspace, one ext4 file per VM disk (a copy-on-write clone of an image), commands
// and terminals through guestd over vsock (guestd/), a tap device and a /30 per VM (firecracker-net.mjs).
//
// What each Backend call becomes:
//   create       clone the image (cp --reflink), grow the disk, tap, start Firecracker, wait for guestd
//   start/stop   cold boot the same disk / guest shutdown (sync + power off), then kill after a grace period
//   pause        guest sync, then Firecracker's Paused (memory kept); unpause resumes and sets the clock
//   commitFork   sync, freeze, clone the disk to forks/<id>.ext4, thaw; create then MOVES that file into the fork
//   commitTemplate  the same clone, to templates/<name>.ext4 (written beside, then renamed over the old one)
//   exec & co.   the same scripts as the Docker backend (workspace-common.mjs), run in the guest as `agent`
//
// Every outside effect goes through an injected seam (run, fs, spawnVm, api, guestClient, killPid, isAlive,
// readProc, spawnTar, sleep, now), so the whole backend is tested against a fake host.
import { existsSync, readFileSync } from "node:fs";
import { freemem, totalmem } from "node:os";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { basename, dirname, join } from "node:path";
import { MIRROR_DIRECTORY, forkImageName, readHostDiskFreeMiB, templateImageName } from "./docker.mjs";
import { MIB, humanSize, imageFile, layoutFor, parseImage, shortId } from "./firecracker-disk.mjs";
import { admissionView, balloonTargetMiB, committedMiB, memoryPressure, parseMemAvailableMiB, parseMemTotalMiB } from "./firecracker-memory.mjs";
import { commandRunner, firecrackerApi, killPid as realKillPid, pidAlive, readProc as realReadProc, realFs, sleep as realSleep, spawnTarStream, spawnVmProcess, statfsSync } from "./firecracker-host.mjs";
import { NET, ensureHostNetwork, slotAddresses, tapSetupCommands, tapTeardownCommands } from "./firecracker-net.mjs";
import { scopeKillCommand, scopedCommand, vmScopeUnit } from "./firecracker-scope.mjs";
import { cgroupMiB, createCounters, oomKillCount, percentile, pressureName, scopeEventsFile, shortHash, sliceFile } from "./firecracker-telemetry.mjs";
import { relayChild, terminalChild } from "./firecracker-stream.mjs";
import { GuestError, createGuestClient, firecrackerTransport } from "./guestd/client.mjs";
import { bootArgsFor, detectArch, normalizeArch } from "./image/spec.mjs";
import {
	BASE_IMAGE_TAG,
	CHECKOUT_SCRIPT,
	CHECKPOINT_SCRIPT,
	EXEC_SCRIPT,
	MAX_FILE_BYTES,
	MAX_OUTPUT_BYTES,
	WORKSPACE_ROOT,
	WORKSPACE_USER,
	READ_SCRIPT,
	WRITE_SCRIPT,
	WorkspaceError,
	envOnStdin,
	failure,
	gitTokenEnv,
	invalid,
	isWorkspaceId,
} from "./workspace-common.mjs";

const VSOCK_PORT = 5000;
const CLOCK_TICKS_PER_SECOND = 100;
const MAX_VCPUS = 32;
const GUEST_SYNC_MS = 15_000;
const PING_MS = 1_500;
const SHUTDOWN_REQUEST_MS = 10_000;
const emptyBuffer = Buffer.alloc(0);

const nodeError = (error, code) => error?.code === code;

/** `promise`, or a rejection after `ms` (the timer never outlives the call). */
async function withTimeout(promise, ms, what) {
	let timer;
	try {
		return await Promise.race([promise, new Promise((_, reject) => (timer = setTimeout(() => reject(new Error(`${what} timed out`)), ms)))]);
	} finally {
		clearTimeout(timer);
	}
}

export function createFirecrackerBackend(options = {}) {
	const {
		dir = "/var/lib/ytimesy-fc",
		kernelPath = join(dir, "images", "vmlinux"),
		firecrackerBin = "firecracker",
		jailer = null,
		// Each VMM in its own transient systemd scope ({slice}), so an agent restart or OOM kill leaves the VMs
		// running and one VM over its memory cap dies alone (firecracker-scope.mjs). null: start the VMM directly.
		scope = null,
		init = "/sbin/ytimesy-init",
		dns = "1.1.1.1",
		blockedCidrs = [],
		balloon = true,
		// Tuning, off by default (measured on nested virtualization, 2026-12-06, a setup since dropped for bare metal:
		// allocation-heavy node work ran 1.5 to 1.8x slower than native). "2M" backs guest memory with hugetlbfs pages: fewer nested page-walk
		// misses, but the pool is reserved up front (vm.nr_hugepages), a machine holds all its RAM, and the balloon
		// cannot hand memory back, so a host carries fewer machines. "Async" runs disk I/O through io_uring.
		// What the host does instead (image/host-setup.sh): transparent huge pages "always", which gave the same
		// first-run speed (1.11x native, gVisor 1.15x) with no reservation; an idle machine held 253 MiB with them,
		// 242 MiB without.
		// Memory the guest touched stays on the host: a busy small machine peaked at 1.7 to 2.7 GiB of RSS (its page
		// cache counts) and is never handed back by the balloon, which nothing inflates. The reclaim is the idle
		// reaper (density.mjs): a machine idle 10 minutes (60 s under memory pressure) is stopped, which returns all
		// of its memory, and the next call cold starts it in about 1.1 s (measured). Risk: a machine kept busy for
		// hours only grows, and admission follows the host's real MemAvailable, so it shows up as fewer admissions.
		hugePages = "None",
		ioEngine = "Sync",
		defaultMachineMiB = 8192,
		readMeminfo = () => readFileSync("/proc/meminfo", "utf8"),
		/** A cgroup file as text (telemetry: the slice and each scope's memory.events); a missing file throws. */
		readCgroup = (path) => readFileSync(path, "utf8"),
		/** One structured log entry (telemetry: fc-vm-exit). */
		log = (entry) => console.log(JSON.stringify(entry)),
		/** The host's CPU architecture: x86_64 or aarch64 (Graviton bare metal); it picks the guest's boot arguments. */
		arch = "x86_64",
		kernelArgs = bootArgsFor(arch),
		bootTimeoutMs = 30_000,
		stopGraceMs = 20_000,
		run = commandRunner(),
		fs = realFs,
		spawnVm = spawnVmProcess,
		api = firecrackerApi,
		guestClient = (vsockPath) => createGuestClient(firecrackerTransport(vsockPath, VSOCK_PORT)),
		killPid = realKillPid,
		isAlive = pidAlive,
		readProc = realReadProc,
		spawnTar = spawnTarStream,
		statfs = statfsSync,
		sleep = realSleep,
		now = Date.now,
	} = options;

	const layoutOptions = { dir, kernelPath, jailer };
	const layoutOf = (id) => layoutFor(id, layoutOptions);
	/** id -> the machine's record (the same as its meta.json). */
	const machines = new Map();
	const locks = new Map();
	const guests = new Map();
	const terminals = new Map();
	const cpuSamples = new Map();
	/** id -> the VMM's last read resident memory (MiB), refreshed with the CPU readings (the reaper's pass). */
	const rssMiB = new Map();
	/** Machines whose VMM is being started (their pid is set a moment later): they count as resident already. */
	const bootingIds = new Set();
	/** id -> the balloon size set by reclaim() (MiB), until prepareUse() deflates it before the next call. */
	const inflated = new Map();
	/** id -> when a call last asked for the machine (prepareUse): a reclaim that began earlier does not inflate under a call. */
	const usedAt = new Map();
	/** Machines the agent is stopping or removing on purpose: their process going away is not an fc-vm-exit. */
	const expectedExits = new Set();
	/** "id:pid" of the exits already logged, and each scope's last seen oom_kill count (telemetry). */
	const exitLogged = new Set();
	const oomSeen = new Map();
	const counters = createCounters();
	/** How late the agent's own timers run (ms, the worst since the last fc-create line): a busy host starves the agent too. */
	const loopDelay = monitorEventLoopDelay({ resolution: 20 });
	loopDelay.enable();
	const loopLagMs = () => {
		const worst = Math.round(loopDelay.max / 1e6);
		loopDelay.reset();
		return worst;
	};
	let loading = null;
	let hostReady = null;

	// ---- small helpers -------------------------------------------------------------------------------

	const must = async (step, command, args, { okCodes = [0], ...runOptions } = {}) => {
		const result = await run(command, args, runOptions);
		if (!okCodes.includes(result.exitCode)) throw failure(step, result);
		return result;
	};

	const guestFor = (id) => {
		let client = guests.get(id);
		if (!client) {
			client = guestClient(layoutOf(id).vsock);
			guests.set(id, client);
		}
		return client;
	};

	/** Serializes lifecycle changes of one machine (start, stop, pause, create, remove, capture). */
	const locked = (id, work) => {
		const previous = locks.get(id) ?? Promise.resolve();
		const result = previous.then(work, work);
		const tail = result.catch(() => {});
		locks.set(id, tail);
		tail.then(() => {
			if (locks.get(id) === tail) locks.delete(id);
		});
		return result;
	};

	const saveMeta = async (machine) => {
		const layout = layoutOf(machine.id);
		await fs.mkdir(layout.metaDir, { recursive: true });
		await fs.writeFile(layout.meta, JSON.stringify(machine));
	};

	/** Loads the machines left on disk by an earlier run of this agent (once). */
	const ready = () => {
		loading ??= (async () => {
			let names = [];
			try {
				names = await fs.readdir(join(dir, "vms"));
			} catch (error) {
				if (!nodeError(error, "ENOENT")) throw error;
			}
			for (const id of names.filter(isWorkspaceId)) {
				try {
					machines.set(id, JSON.parse(await fs.readFile(layoutOf(id).meta, "utf8")));
				} catch {
					// A directory without a record is a create that never finished; remove it.
					await fs.rm(layoutOf(id).metaDir, { recursive: true, force: true }).catch(() => {});
				}
			}
		})();
		return loading;
	};

	const need = async (id) => {
		await ready();
		const machine = machines.get(id);
		if (!machine) throw new WorkspaceError(404, "workspace not found");
		return machine;
	};

	/** True when the machine's VMM process is running (a recycled process id is not the machine). */
	const alive = async (machine) => {
		if (!machine.pid || !isAlive(machine.pid)) {
			noteUnexpectedExit(machine);
			return false;
		}
		// The check guards against a reused pid. While the VMM starts (systemd-run's exec under a burst of boots) its command line
		// can read empty or fail for a moment; a process that still exists then is the VMM, not a dead one: calling it dead failed
		// the create and killed a healthy VM milliseconds after it started (the soak's "process-gone" exits).
		try {
			const command = await readProc(`/proc/${machine.pid}/cmdline`);
			if (command.trim() === "" || /firecracker|jailer/.test(command)) return true;
		} catch {
			if (isAlive(machine.pid)) return true;
		}
		noteUnexpectedExit(machine);
		return false;
	};

	/** The oom_kill count of a machine's scope cgroup (0 when there is no such file). */
	const scopeOomKills = (id) => {
		try {
			return oomKillCount(readCgroup(scopeEventsFile(id)));
		} catch {
			return 0;
		}
	};

	/** A telemetry line; logging never fails a call. */
	const emit = (entry) => {
		try {
			log(entry);
		} catch {
			// logging never fails a call
		}
	};

	/** A machine whose process is gone and which the agent did not stop: one fc-vm-exit line, once. */
	function noteUnexpectedExit(machine) {
		if (!machine.pid || expectedExits.has(machine.id)) return;
		const key = `${machine.id}:${machine.pid}`;
		if (exitLogged.has(key)) return;
		exitLogged.add(key);
		const entry = { level: "warn", message: "fc-vm-exit", id: shortHash(machine.id), reason: scope && scopeOomKills(machine.id) > 0 ? "oom-kill" : "process-gone" };
		// The last kernel and VMM lines of the VM's own log and what systemd says of its scope: why it went (a guest panic, a VMM
		// error, a signal, the cgroup OOM killer).
		Promise.all([exitTail(machine.id), exitJournal(machine.id)])
			.then(([tail, systemd]) => log({ ...entry, ...(tail.length ? { tail } : {}), ...(systemd.length ? { systemd } : {}) }))
			.catch(() => {
				try {
					log(entry);
				} catch {
					// logging never fails a call
				}
			});
	}

	const printable = (lines) => lines.map((line) => line.replace(/[^\x20-\x7e]/g, "").slice(0, 220)).filter(Boolean);

	/** The kernel's and the VMM's own lines (the serial console carries no workload output: tools run over vsock), the last few. */
	const exitTail = async (id) => {
		try {
			const text = await fs.readFile(layoutOf(id).log, "utf8");
			const wanted = /error|warn|panic|out of memory|oom|killed|fatal|signal|segfault|exit|vmm|firecracker|^\[\s*\d+\.\d+\]/i;
			return printable(text.split("\n").filter((line) => wanted.test(line)).slice(-12));
		} catch {
			return [];
		}
	};

	/** systemd's last lines about the VM's scope: "killed by the OOM killer", "Failed with result 'signal'", or a clean stop. */
	const exitJournal = async (id) => {
		if (!scope) return [];
		try {
			const result = await run("journalctl", ["-u", vmScopeUnit(id), "-n", "6", "--no-pager", "-o", "cat"], { timeoutMs: 5_000 });
			return printable(result.stdout.toString().split("\n")).slice(-6);
		} catch {
			return [];
		}
	};

	const vmState = async (machine) => {
		try {
			const answer = await api(layoutOf(machine.id).api, "GET", "/");
			return answer.body?.state ?? "Running";
		} catch {
			return "Running";
		}
	};

	const apiMust = async (machine, method, path, body) => {
		let answer;
		try {
			answer = await api(layoutOf(machine.id).api, method, path, body);
		} catch (error) {
			throw new WorkspaceError(500, `Firecracker ${method} ${path} failed: ${error.message}`);
		}
		if (answer.status < 200 || answer.status >= 300) throw new WorkspaceError(500, `Firecracker ${method} ${path} failed: ${answer.body?.fault_message ?? answer.status}`);
		return answer;
	};

	/** Best effort, bounded: a frozen or dead guest must not hold a capture up. */
	const syncGuest = async (machine) => {
		try {
			await withTimeout(guestFor(machine.id).sync(), GUEST_SYNC_MS, "guest sync");
		} catch {
			// carry on: a copy of an unsynced disk is still a crash-consistent copy
		}
	};

	const setClock = (machine) => guestFor(machine.id).setClock().catch(() => {});

	// ---- the host: forwarding, firewall, KVM ---------------------------------------------------------

	const ensureHost = () => {
		hostReady ??= ensureHostNetwork(run, { blockedCidrs }).catch((error) => {
			hostReady = null;
			throw error;
		});
		return hostReady;
	};

	// ---- booting and stopping ------------------------------------------------------------------------

	const bootConfig = (machine, layout) => {
		const address = slotAddresses(machine.slot);
		return {
			"boot-source": {
				kernel_image_path: layout.seen.kernel,
				boot_args: `${kernelArgs} init=${init} ytimesy.hostname=workspace ytimesy.ip=${address.guest}/${address.mask} ytimesy.gw=${address.host} ytimesy.dns=${dns}`,
			},
			drives: [{ drive_id: "rootfs", path_on_host: layout.seen.rootfs, is_root_device: true, is_read_only: false, ...(ioEngine === "Async" ? { io_engine: "Async" } : {}) }],
			"machine-config": { vcpu_count: Math.min(MAX_VCPUS, Math.max(1, Math.ceil(machine.cpu))), mem_size_mib: machine.memoryMiB, smt: false, ...(hugePages === "2M" ? { huge_pages: "2M" } : {}) },
			"network-interfaces": [{ iface_id: "eth0", guest_mac: address.mac, host_dev_name: address.tap }],
			vsock: { guest_cid: 3, uds_path: layout.seen.vsock },
			...(balloon && hugePages !== "2M" ? { balloon: { amount_mib: 0, deflate_on_oom: true, stats_polling_interval_s: 0 } } : {}),
		};
	};

	const vmmArguments = (machine, layout) => {
		if (!jailer) return [firecrackerBin, ["--api-sock", layout.seen.api, "--config-file", layout.seen.config, "--id", `fc${shortId(machine.id)}`]];
		return [
			jailer.bin ?? "jailer",
			["--id", layout.jailId, "--exec-file", firecrackerBin, "--uid", String(jailer.uid), "--gid", String(jailer.gid), "--chroot-base-dir", jailer.chrootBase, "--", "--config-file", layout.seen.config, "--api-sock", layout.seen.api],
		];
	};

	const logTail = async (layout) => {
		try {
			const text = await fs.readFile(layout.log, "utf8");
			return `: ${text.trim().slice(-600)}`;
		} catch {
			return "";
		}
	};

	/** Waits until guestd answers on vsock; fails early if the VMM dies. */
	const waitForGuest = async (machine, layout) => {
		const deadline = now() + bootTimeoutMs;
		const client = guestFor(machine.id);
		for (let delay = 20; ; delay = Math.min(Math.round(delay * 1.5), 200)) {
			if (!(await alive(machine))) throw new WorkspaceError(503, `the workspace VM exited while starting${await logTail(layout)}`);
			try {
				// A guest that accepts the connection but never answers must not hold one attempt for long.
				await withTimeout(client.ping(), PING_MS, "guest ping");
				return;
			} catch {
				// not up yet
			}
			if (now() >= deadline) throw new WorkspaceError(503, `the workspace did not come up within ${Math.round(bootTimeoutMs / 1000)} s${await logTail(layout)}`);
			await sleep(delay);
		}
	};

	/** Brings a machine's VM up from its disk (a cold boot) and waits until it can take commands. */
	const boot = async (machine) => {
		const layout = layoutOf(machine.id);
		await ensureHost();
		for (const [command, args, { tolerate } = {}] of tapSetupCommands(machine.slot, jailer ?? {})) {
			const result = await run(command, args, { timeoutMs: 30_000 });
			if (result.exitCode !== 0 && !tolerate?.test(result.stderr.toString())) throw failure(`network for ${machine.id}`, result);
		}
		await fs.mkdir(join(dir, "s"), { recursive: true });
		await fs.rm(layout.api, { force: true });
		await fs.rm(layout.vsock, { force: true });
		await fs.mkdir(layout.root, { recursive: true });
		if (jailer) await prepareJail(layout);
		await fs.writeFile(layout.config, JSON.stringify(bootConfig(machine, layout)));
		const [vmm, vmmArgs] = vmmArguments(machine, layout);
		const [command, args] = scope ? scopedCommand(machine, vmm, vmmArgs, scope) : [vmm, vmmArgs];
		const { pid } = spawnVm(command, args, { logPath: layout.log });
		machine.pid = pid;
		await saveMeta(machine);
		await waitForGuest(machine, layout);
		await setClock(machine);
	};
	const bootCounted = async (machine) => {
		bootingIds.add(machine.id);
		try {
			await boot(machine);
		} finally {
			bootingIds.delete(machine.id);
		}
	};

	/** The jailer builds its own dev/ and run/ and copies the VMM in; what is left from a last boot is cleared, the disk and kernel are kept. */
	const prepareJail = async (layout) => {
		for (const stale of ["dev", "run", firecrackerBin.split("/").at(-1)]) await fs.rm(join(layout.root, stale), { recursive: true, force: true });
		try {
			await fs.link(kernelPath, layout.kernelInJail);
		} catch (error) {
			if (!nodeError(error, "EEXIST")) await must("kernel copy", "cp", ["--reflink=auto", "--", kernelPath, layout.kernelInJail]);
		}
		await must("jail ownership", "chown", [`${jailer.uid}:${jailer.gid}`, layout.kernelInJail, layout.rootfs]);
	};

	/** The VMM's resident memory, from /proc/<pid>/status (VmRSS, kB), kept for admission; no reading leaves the old one. */
	const readRss = async (machine) => {
		try {
			const status = await readProc(`/proc/${machine.pid}/status`);
			const kb = Number(/^VmRSS:\s+(\d+)\s+kB/m.exec(status)?.[1]);
			if (Number.isFinite(kb)) rssMiB.set(machine.id, Math.floor(kb / 1024));
		} catch {
			// the process went away between looks
		}
	};

	const afterExit = async (machine) => {
		const layout = layoutOf(machine.id);
		machine.pid = null;
		cpuSamples.delete(machine.id);
		rssMiB.delete(machine.id);
		inflated.delete(machine.id);
		expectedExits.delete(machine.id);
		for (const key of [...exitLogged]) if (key.startsWith(`${machine.id}:`)) exitLogged.delete(key);
		oomSeen.delete(machine.id);
		await fs.rm(layout.api, { force: true }).catch(() => {});
		await fs.rm(layout.vsock, { force: true }).catch(() => {});
		await saveMeta(machine).catch(() => {});
	};

	const waitForExit = async (machine, ms) => {
		const deadline = now() + ms;
		while (isAlive(machine.pid)) {
			if (now() >= deadline) return false;
			await sleep(50);
		}
		return true;
	};

	/** Kills the machine's VMM: its whole scope first (nothing it started survives), then the pid, in case systemd could not. */
	const killVm = async (machine) => {
		expectedExits.add(machine.id);
		if (scope) {
			const [command, args] = scopeKillCommand(machine.id);
			await run(command, args, { timeoutMs: 10_000 }).catch(() => {});
		}
		killPid(machine.pid, "SIGKILL");
	};

	const resumeVm = async (machine) => {
		await apiMust(machine, "PATCH", "/vm", { state: "Resumed" });
		await setClock(machine);
	};

	const stopMachine = async (machine) => {
		expectedExits.add(machine.id);
		if (!(await alive(machine))) return afterExit(machine);
		// A frozen VM cannot take a shutdown request; thaw it first (the reaper does too).
		if ((await vmState(machine)) === "Paused") await apiMust(machine, "PATCH", "/vm", { state: "Resumed" }).catch(() => {});
		await withTimeout(guestFor(machine.id).shutdown(), SHUTDOWN_REQUEST_MS, "guest shutdown").catch(() => {});
		if (!(await waitForExit(machine, stopGraceMs))) {
			await killVm(machine);
			await waitForExit(machine, 5_000);
		}
		await afterExit(machine);
	};

	const dropMachine = async (id) => {
		await ready();
		const machine = machines.get(id);
		const layout = layoutOf(id);
		expectedExits.add(id);
		if (machine?.pid && isAlive(machine.pid)) {
			await killVm(machine);
			await waitForExit(machine, 5_000);
		}
		if (machine) for (const [command, args, options] of tapTeardownCommands(machine.slot)) await run(command, args, options).catch(() => {});
		await fs.rm(layout.metaDir, { recursive: true, force: true });
		if (layout.jailDir) await fs.rm(layout.jailDir, { recursive: true, force: true });
		await fs.rm(layout.api, { force: true }).catch(() => {});
		await fs.rm(layout.vsock, { force: true }).catch(() => {});
		machines.delete(id);
		guests.delete(id);
		cpuSamples.delete(id);
		expectedExits.delete(id);
		oomSeen.delete(id);
		for (const key of [...terminals.keys()]) if (key.startsWith(`${id}:`)) terminals.delete(key);
	};

	// ---- slots, images and disk ----------------------------------------------------------------------

	const allocateSlot = () => {
		const taken = new Set([...machines.values()].map((machine) => machine.slot));
		for (let slot = 0; slot < NET.maxSlots; slot += 1) if (!taken.has(slot)) return slot;
		throw new WorkspaceError(503, "no free network slot on this host");
	};

	const cloneFile = async (from, to) => {
		await must("copy disk", "cp", ["--reflink=auto", "--sparse=always", "--", from, to]);
	};

	const growDisk = async (path, diskMiB) => {
		if ((await fs.stat(path)).size >= diskMiB * MIB) return;
		await must("grow disk", "truncate", ["-s", `${diskMiB}M`, path]);
		// 1: errors were corrected, which is how a copy of a live disk comes out.
		await must("check disk", "e2fsck", ["-fp", path], { okCodes: [0, 1] });
		await must("grow filesystem", "resize2fs", [path]);
	};

	/**
	 * `file` grown to `diskMiB`, made once per size and then shared by reflink. Growing a disk (the check and the resize) took
	 * 2.5 to 3.5 s of every create in a 128-VM soak and more under a burst; a copy that is already the size makes a create's
	 * disk a one-millisecond clone. The copy is named by the source's size and time, so a rebuilt image or template gets a new one;
	 * a build that fails leaves the create on the old path (clone, then grow).
	 */
	const grownCopies = new Map();
	const grownSource = async (file, diskMiB) => {
		const info = await fs.stat(file);
		if (info.size >= diskMiB * MIB) return file;
		const prefix = `${basename(file, ".ext4")}-${diskMiB}m-`;
		const target = join(dir, "grown", `${prefix}${Math.round(info.mtimeMs)}-${info.size}.ext4`);
		let pending = grownCopies.get(target);
		if (!pending) {
			pending = (async () => {
				try {
					await fs.stat(target);
					return target;
				} catch {
					// not made yet
				}
				const partial = `${target}.partial`;
				try {
					await fs.mkdir(dirname(target), { recursive: true });
					await cloneFile(file, partial);
					await growDisk(partial, diskMiB);
					await fs.rename(partial, target);
				} catch (error) {
					await fs.rm(partial, { force: true }).catch(() => {});
					throw error;
				}
				// Older copies of this source at this size are no use any more.
				for (const name of await fs.readdir(dirname(target)).catch(() => [])) {
					if (name.startsWith(prefix) && join(dirname(target), name) !== target) await fs.rm(join(dirname(target), name), { force: true }).catch(() => {});
				}
				return target;
			})();
			grownCopies.set(target, pending);
			pending.catch(() => grownCopies.delete(target));
		}
		return pending;
	};

	const sourceOf = async (image) => {
		const parsed = parseImage(image);
		if (!parsed) throw invalid("image is not an image this host can start from");
		const file = imageFile(parsed, layoutOptions);
		try {
			await fs.stat(file);
		} catch {
			if (parsed.kind === "base") throw new WorkspaceError(503, "the base image is not built on this host");
			throw new WorkspaceError(500, `create failed: ${parsed.kind} image ${image} is not on this host`);
		}
		return { parsed, file };
	};

	// ---- guest calls ---------------------------------------------------------------------------------

	const raw = (result) => ({
		stdout: result.stdout,
		stderr: result.stderr,
		exitCode: result.timedOut ? 124 : (result.exitCode ?? 1),
		killed: Boolean(result.timedOut),
		truncated: Boolean(result.truncated),
		stdoutTruncated: Boolean(result.stdoutTruncated),
	});

	/** A command in the guest as `user`. A guest that cannot be reached answers exit 127, as a missing docker does. */
	const inGuest = async (id, request, { stdin } = {}) => {
		counters.add("execs");
		try {
			return raw(await guestFor(id).exec({ cwd: WORKSPACE_ROOT, user: WORKSPACE_USER, ...request }, { stdin, encoding: "buffer" }));
		} catch (error) {
			if (!(error instanceof GuestError)) throw error;
			return { stdout: emptyBuffer, stderr: Buffer.from(`the workspace could not be reached (${error.message})`), exitCode: 127, killed: false, truncated: false, stdoutTruncated: false };
		}
	};

	const script = (script, ...args) => ["bash", "-c", script, "workspace-script", ...args];

	const succeeded = async (step, id, request, io) => {
		const result = await inGuest(id, request, io);
		if (result.exitCode !== 0) throw failure(step, result);
		return result;
	};

	/** The disk of a machine copied to `destination` while it is frozen and synced (see commitFork). */
	const capture = (id, destination, { pauseFirst, atomic }) =>
		locked(id, async () => {
			const machine = await need(id);
			const layout = layoutOf(id);
			await fs.mkdir(dirname(destination), { recursive: true });
			const target = atomic ? `${destination}.tmp` : destination;
			let frozen = false;
			try {
				if (pauseFirst && (await alive(machine)) && (await vmState(machine)) !== "Paused") {
					await syncGuest(machine);
					await apiMust(machine, "PATCH", "/vm", { state: "Paused" });
					frozen = true;
				}
				await cloneFile(layout.rootfs, target);
				if (atomic) await fs.rename(target, destination);
			} catch (error) {
				await fs.rm(target, { force: true }).catch(() => {});
				throw error;
			} finally {
				if (frozen) await resumeVm(machine).catch(() => {});
			}
		});

	// ---- the Backend ---------------------------------------------------------------------------------

	return {
		kind: "firecracker",
		runtime: "firecracker",
		arch: normalizeArch(arch),
		bootArgs: kernelArgs,
		defaultImage: BASE_IMAGE_TAG,
		diskFreeMiB: () => readHostDiskFreeMiB(statfs, dir),

		/** Checks, once at start-up, that this host can run Firecracker at all; throws a message naming what is missing. */
		async preflight() {
			try {
				await fs.stat("/dev/kvm");
			} catch {
				throw new Error("/dev/kvm is missing: Firecracker needs hardware virtualization (a bare-metal instance: nested virtualization lost VMs under load)");
			}
			const version = await run(firecrackerBin, ["--version"], { timeoutMs: 15_000 });
			if (version.exitCode !== 0) throw new Error(`${firecrackerBin} does not run: ${version.stderr.toString().trim()}`);
			for (const [what, path] of [["guest kernel", kernelPath], ["base image", imageFile({ kind: "base" }, layoutOptions)]])
				await fs.stat(path).catch(() => {
					throw new Error(`the ${what} is missing at ${path}`);
				});
			await ensureHost();
			await ready();
		},

		async inspect(id) {
			await ready();
			const machine = machines.get(id);
			if (!machine) return null;
			const running = await alive(machine);
			return {
				id,
				running,
				paused: running && (await vmState(machine)) === "Paused",
				cpu: machine.cpu,
				memoryMiB: machine.memoryMiB,
				diskMiB: machine.diskMiB,
				forkImage: machine.forkImage ?? null,
			};
		},
		async listIds() {
			await ready();
			return [...machines.keys()];
		},
		async residentIds() {
			await ready();
			const resident = [];
			for (const machine of machines.values()) if (await alive(machine)) resident.push(machine.id);
			return resident;
		},

		create(spec, forkImage) {
			return locked(spec.id, async () => {
				await ready();
				if (machines.has(spec.id)) return;
				const { parsed, file } = await sourceOf(spec.image);
				await fs.stat(kernelPath).catch(() => {
					throw new WorkspaceError(503, `the guest kernel is missing at ${kernelPath}`);
				});
				const machine = {
					id: spec.id,
					cpu: spec.cpu,
					memoryMiB: spec.memoryMiB,
					diskMiB: spec.diskMiB,
					image: spec.image ?? BASE_IMAGE_TAG,
					forkImage: forkImage ?? null,
					slot: allocateSlot(),
					pid: null,
					createdAt: new Date().toISOString(),
				};
				machines.set(machine.id, machine);
				const layout = layoutOf(machine.id);
				try {
					const startedAt = now();
					const boots = bootingIds.size;
					await fs.mkdir(layout.root, { recursive: true });
					const madeAt = now();
					// A fork's copy is its own: move it in. Anything else is cloned.
					if (parsed.kind === "fork") await fs.rename(file, layout.rootfs);
					else await cloneFile(await grownSource(file, spec.diskMiB).catch(() => file), layout.rootfs);
					const copiedAt = now();
					await growDisk(layout.rootfs, spec.diskMiB);
					const grownAt = now();
					await saveMeta(machine);
					const clonedAt = now();
					await bootCounted(machine);
					const bootedAt = now();
					await succeeded("workspace setup", machine.id, { argv: ["install", "-d", "-o", WORKSPACE_USER, "-g", WORKSPACE_USER, WORKSPACE_ROOT], user: "root", cwd: "/", timeoutMs: 60_000 });
					// Where a create's time goes under a burst (the 100-user run: 5 s for the first chats, 60 to 75 s once hundreds were in flight).
					emit({ level: "info", message: "fc-create", id: shortHash(machine.id), cloneMs: clonedAt - startedAt, mkdirMs: madeAt - startedAt, copyMs: copiedAt - madeAt, growMs: grownAt - copiedAt, metaMs: clonedAt - grownAt, bootMs: bootedAt - clonedAt, setupMs: now() - bootedAt, totalMs: now() - startedAt, booting: boots, loopLagMs: loopLagMs() });
				} catch (error) {
					await dropMachine(machine.id).catch(() => {});
					throw error;
				}
			});
		},
		start(id) {
			return locked(id, async () => {
				const machine = await need(id);
				if (await alive(machine)) {
					if ((await vmState(machine)) === "Paused") await resumeVm(machine);
					return;
				}
				try {
					const startedAt = now();
					await bootCounted(machine);
					emit({ level: "info", message: "fc-start", id: shortHash(machine.id), bootMs: now() - startedAt, booting: bootingIds.size });
				} catch (error) {
					if (machine.pid) await killVm(machine);
					await afterExit(machine).catch(() => {});
					throw error;
				}
			});
		},
		stop(id) {
			return locked(id, async () => stopMachine(await need(id)));
		},
		pause(id) {
			return locked(id, async () => {
				const machine = await need(id);
				if (!(await alive(machine))) throw new WorkspaceError(500, "pause failed: the workspace is not running");
				if ((await vmState(machine)) === "Paused") return;
				// The disk must hold everything before memory freezes: a copy of a paused machine is its disk.
				await syncGuest(machine);
				await apiMust(machine, "PATCH", "/vm", { state: "Paused" });
			});
		},
		unpause(id) {
			return locked(id, async () => {
				await ready();
				const machine = machines.get(id);
				if (!machine || !(await alive(machine))) return;
				if ((await vmState(machine)) === "Paused") await resumeVm(machine);
			});
		},
		remove(id) {
			return locked(id, () => dropMachine(id));
		},
		async removeImage(image) {
			try {
				const parsed = parseImage(image);
				if (parsed?.kind === "fork") await fs.rm(imageFile(parsed, layoutOptions), { force: true });
			} catch {
				// best effort
			}
		},

		exec: (id, { command, cwd, timeoutMs, env }) =>
			inGuest(id, { argv: ["bash", "-c", EXEC_SCRIPT, "workspace-exec", command, cwd], timeoutMs, maxOutputBytes: MAX_OUTPUT_BYTES }, { stdin: envOnStdin(env) }),
		readFile: (id, path) => inGuest(id, { argv: script(READ_SCRIPT, path), timeoutMs: 120_000, maxOutputBytes: MAX_FILE_BYTES }),
		async writeFile(id, { path, bytes, mode }) {
			await succeeded("write", id, { argv: script(WRITE_SCRIPT, path, mode === undefined ? "" : mode.toString(8).padStart(4, "0")), timeoutMs: 120_000 }, { stdin: bytes });
		},
		async checkout(id, { url, ref, token, wipRef }, { mirrored }) {
			await succeeded(
				"checkout",
				id,
				{ argv: script(CHECKOUT_SCRIPT, url, ref, wipRef ?? "", ...(mirrored ? [MIRROR_DIRECTORY] : [])), timeoutMs: 15 * 60_000 },
				{ stdin: envOnStdin(gitTokenEnv(token)) },
			);
		},
		checkpoint: (id, { remote, ref, token, message }) =>
			inGuest(id, { argv: script(CHECKPOINT_SCRIPT, remote, ref, message), timeoutMs: 10 * 60_000 }, { stdin: envOnStdin(gitTokenEnv(token)) }),
		async copyMirrorIn(id, hostPath) {
			try {
				await guestFor(id).tarIn(MIRROR_DIRECTORY, spawnTar(hostPath), { user: WORKSPACE_USER });
			} catch (error) {
				throw new WorkspaceError(500, `mirror copy failed: ${error.message}`);
			}
		},
		async removeMirror(id) {
			await inGuest(id, { argv: ["rm", "-rf", "--", MIRROR_DIRECTORY], user: "root", cwd: "/", timeoutMs: 60_000 }).catch(() => {});
		},
		// A fork's disk is a copy of its parent's whole disk, /tmp included (init.sh keeps /tmp on the root disk).
		async copyScratch() {},

		async commitFork(id, newId, { pauseFirst }) {
			await capture(id, imageFile({ kind: "fork", id: newId }, layoutOptions), { pauseFirst, atomic: false });
			return forkImageName(newId);
		},
		async commitTemplate(id, name, { pauseFirst }) {
			await capture(id, imageFile({ kind: "template", name }, layoutOptions), { pauseFirst, atomic: true });
			return templateImageName(name);
		},
		async templates() {
			const folder = join(dir, "templates");
			let names;
			try {
				names = await fs.readdir(folder);
			} catch (error) {
				if (nodeError(error, "ENOENT")) return [];
				throw error;
			}
			const templates = [];
			for (const file of names.filter((name) => name.endsWith(".ext4"))) {
				const info = await fs.stat(join(folder, file)).catch(() => null);
				if (info) templates.push({ name: file.slice(0, -".ext4".length), size: humanSize(info.blocks * 512), createdAt: new Date(info.mtimeMs).toISOString() });
			}
			return templates;
		},
		async removeTemplate(name) {
			const file = imageFile({ kind: "template", name }, layoutOptions);
			if (!(await fs.stat(file).catch(() => null))) return false;
			await fs.rm(file, { force: true });
			return true;
		},

		async cpuPercentages() {
			await ready();
			const cpu = new Map();
			for (const machine of machines.values()) {
				if (!(await alive(machine))) continue;
				try {
					await readRss(machine);
					const stat = await readProc(`/proc/${machine.pid}/stat`);
					// Fields after the ")" that ends the command name: state is the 3rd field of the line.
					const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
					const ticks = Number(fields[11]) + Number(fields[12]);
					const startTicks = Number(fields[19]);
					const at = now();
					const previous = cpuSamples.get(machine.id);
					cpuSamples.set(machine.id, { pid: machine.pid, ticks, at });
					let percent;
					if (previous && previous.pid === machine.pid && at > previous.at) percent = ((ticks - previous.ticks) / CLOCK_TICKS_PER_SECOND / ((at - previous.at) / 1000)) * 100;
					else {
						// No earlier look: the average since the VM started.
						const uptime = Number.parseFloat(await readProc("/proc/uptime"));
						const lived = uptime - startTicks / CLOCK_TICKS_PER_SECOND;
						percent = lived > 0 ? (ticks / CLOCK_TICKS_PER_SECOND / lived) * 100 : 0;
					}
					if (Number.isFinite(percent)) cpu.set(machine.id, Math.max(0, percent));
				} catch {
					// no reading for this one
				}
			}
			return cpu;
		},

		spawnPty(id, { session, cols, rows, cwd, command }) {
			return terminalChild(async () => {
				const opened = await guestFor(id).pty({ command, cwd, cols, rows, user: WORKSPACE_USER, env: { SHELL: "/bin/bash" } });
				terminals.set(`${id}:${session}`, opened);
				return opened;
			});
		},
		async resizePty(id, session, cols, rows) {
			terminals.get(`${id}:${session}`)?.resize(cols, rows);
		},
		async hangupPty(id, session, running) {
			const opened = terminals.get(`${id}:${session}`);
			terminals.delete(`${id}:${session}`);
			if (running) opened?.kill("SIGHUP");
		},
		async address(id) {
			await ready();
			const machine = machines.get(id);
			if (!machine || !(await alive(machine))) return null;
			return slotAddresses(machine.slot).guest;
		},
		spawnRelay: (id, port) => relayChild(() => guestFor(id).connect(port)),

		/**
		 * With huge pages the memory a machine needs is its whole RAM, taken from the reserved pool (the host's
		 * MemAvailable no longer counts it), so admission counts the pool's free pages and a machine's full size.
		 * Absent without huge pages: createWorkspaces then reads the host's available memory as before.
		 */
		...(hugePages === "2M"
			? {
					memoryAdmission() {
						const meminfo = readMeminfo();
						const free = Number(/^HugePages_Free:\s+(\d+)/m.exec(meminfo)?.[1] ?? 0);
						const sizeKb = Number(/^Hugepagesize:\s+(\d+)\s+kB/m.exec(meminfo)?.[1] ?? 2048);
						return { availableMiB: Math.floor((free * sizeKb) / 1024), perWorkspaceMiB: defaultMachineMiB };
					},
				}
			: {
					/**
					 * Admission by reservation (firecracker-memory.mjs): every resident machine counts at 1280 MiB or what its
					 * VMM holds when that is more, against RAM minus the host reserve, and nothing is admitted while the
					 * host's real MemAvailable is under max(10 GiB, 6% of RAM). A 64 GiB host reads 64 slots at 900 MiB each, a 384 GiB metal host about 390.
					 */
					memoryAdmission() {
						let meminfo;
						try {
							meminfo = readMeminfo();
						} catch {
							// No /proc/meminfo (not Linux): the figures Node has, so admission still answers.
							meminfo = `MemTotal: ${Math.floor(totalmem() / 1024)} kB\nMemAvailable: ${Math.floor(freemem() / 1024)} kB\n`;
						}
						const rssMibs = [];
						for (const machine of machines.values()) if (machine.pid || bootingIds.has(machine.id)) rssMibs.push(rssMiB.get(machine.id) ?? 0);
						return admissionView({
							totalMiB: parseMemTotalMiB(meminfo) ?? Math.floor(totalmem() / MIB),
							hostAvailableMiB: parseMemAvailableMiB(meminfo),
							rssMibs,
						});
					},
				}),

		/** Called by createWorkspaces when it turns a workspace away because the host is full (telemetry). */
		noteAdmissionRefusal() {
			counters.add("admissionRefusals");
		},

		/**
		 * The fc-memory figures (firecracker-telemetry.mjs) from what the agent already holds: the host's meminfo, each
		 * VMM's RSS as the reaper's pass last read it, the balloon sizes and the slice's cgroup files. The counts start
		 * again from zero at each call. No process is run and no VM is sampled here.
		 */
		memoryTelemetry() {
			let info;
			try {
				info = readMeminfo();
			} catch {
				info = `MemTotal: ${Math.floor(totalmem() / 1024)} kB\nMemAvailable: ${Math.floor(freemem() / 1024)} kB\n`;
			}
			const rssMibs = [];
			let resident = 0;
			for (const machine of machines.values()) {
				if (!machine.pid) continue;
				resident += 1;
				rssMibs.push(rssMiB.get(machine.id) ?? 0);
			}
			const hostAvailable = parseMemAvailableMiB(info);
			const fromCgroup = (name) => {
				try {
					return cgroupMiB(readCgroup(sliceFile(name)));
				} catch {
					return null;
				}
			};
			let oomKills = 0;
			if (scope) {
				for (const machine of machines.values()) {
					if (!machine.pid) continue;
					const kills = scopeOomKills(machine.id);
					if (kills > (oomSeen.get(machine.id) ?? 0)) oomKills += kills - (oomSeen.get(machine.id) ?? 0);
					oomSeen.set(machine.id, kills);
				}
			}
			let balloonInflatedMiB = 0;
			for (const size of inflated.values()) balloonInflatedMiB += size;
			const sum = rssMibs.reduce((total, value) => total + value, 0);
			const counts = counters.take();
			return {
				memAvailableMiB: hostAvailable,
				memTotalMiB: parseMemTotalMiB(info) ?? Math.floor(totalmem() / MIB),
				residentVms: resident,
				bootingVms: bootingIds.size,
				sumVmmRssMiB: sum,
				maxVmmRssMiB: rssMibs.length ? Math.max(...rssMibs) : 0,
				p50VmmRssMiB: percentile(rssMibs, 50),
				p95VmmRssMiB: percentile(rssMibs, 95),
				sliceCurrentMiB: fromCgroup("memory.current"),
				slicePeakMiB: fromCgroup("memory.peak"),
				balloonInflatedMiB,
				trimmedVms: inflated.size,
				reservedMiB: committedMiB(rssMibs),
				pressure: pressureName(memoryPressure(hostAvailable, parseMemTotalMiB(info) ?? Math.floor(totalmem() / MIB))),
				execs: counts.execs,
				trims: counts.trims,
				admissionRefusals: counts.admissionRefusals,
				oomKills,
			};
		},

		/**
		 * Gives an idle machine's memory back: the guest drops its caches (guestd "trim"), then the balloon takes what
		 * it reports free, keeping 256 MiB and a floor of 768 MiB of RAM. Firecracker v1.10 has no free page
		 * reporting, so this is the only way guest memory returns to the host short of stopping the machine.
		 * Skipped with the balloon off (WORKSPACE_HOST_FC_BALLOON=off), with huge pages, for a machine that is not
		 * running, and when a call asked for the machine while the trim ran. prepareUse() deflates before the next call.
		 */
		async reclaim(id) {
			if (!balloon || hugePages === "2M") return { reclaimed: false, reason: "balloon off" };
			const machine = machines.get(id);
			if (!machine || !(await alive(machine))) return { reclaimed: false, reason: "not running" };
			const started = now();
			let report;
			try {
				report = await withTimeout(guestFor(id).trim(), GUEST_SYNC_MS, "guest trim");
			} catch (error) {
				return { reclaimed: false, reason: `trim failed: ${error.message}` };
			}
			if ((usedAt.get(id) ?? 0) >= started) return { reclaimed: false, reason: "in use" };
			const target = balloonTargetMiB({ guestMiB: machine.memoryMiB, memFreeMiB: report.memFreeMiB });
			if (target < 64) return { reclaimed: false, reason: "nothing to take" };
			await apiMust(machine, "PATCH", "/balloon", { amount_mib: target });
			inflated.set(id, target);
			counters.add("trims");
			return { reclaimed: true, balloonMiB: target };
		},

		/** Called before a call uses the machine: hands back what reclaim() took, so the guest has all its RAM. */
		async prepareUse(id) {
			usedAt.set(id, now());
			if (!inflated.has(id)) return;
			const machine = machines.get(id);
			if (!machine) return;
			try {
				await apiMust(machine, "PATCH", "/balloon", { amount_mib: 0 });
				inflated.delete(id);
			} catch {
				// deflate_on_oom lets the guest take it back by itself; the next call tries again
			}
		},

		/** Inflates the machine's balloon so the guest gives `amountMiB` of memory back to the host. */
		async setBalloon(id, amountMiB) {
			await apiMust(await need(id), "PATCH", "/balloon", { amount_mib: amountMiB });
		},
	};
}

/** The backend as the host agent's environment configures it (see the WORKSPACE_HOST_FC_* names). */
export function createFirecrackerBackendFromEnv(env = process.env, overrides = {}) {
	const dir = env.WORKSPACE_HOST_FC_DIR || "/var/lib/ytimesy-fc";
	const jailerOn = env.WORKSPACE_HOST_FC_JAILER === "1";
	const hugePages = (env.WORKSPACE_HOST_FC_HUGEPAGES || "None").trim();
	if (!["None", "2M"].includes(hugePages)) throw new Error(`WORKSPACE_HOST_FC_HUGEPAGES must be None or 2M (got "${hugePages}")`);
	const scopeSetting = (env.WORKSPACE_HOST_FC_SCOPE || "auto").trim();
	if (!["auto", "on", "off"].includes(scopeSetting)) throw new Error(`WORKSPACE_HOST_FC_SCOPE must be auto, on or off (got "${scopeSetting}")`);
	const { hasSystemd = () => existsSync("/run/systemd/system"), ...rest } = overrides;
	// WORKSPACE_HOST_FC_ARCH (or YTIMESY_FC_ARCH) says x86_64 or aarch64; unset, it is the CPU Node runs on.
	const arch = env.WORKSPACE_HOST_FC_ARCH?.trim() ? normalizeArch(env.WORKSPACE_HOST_FC_ARCH) : detectArch(env);
	const ioEngine = (env.WORKSPACE_HOST_FC_IO_ENGINE || "Sync").trim();
	if (!["Sync", "Async"].includes(ioEngine)) throw new Error(`WORKSPACE_HOST_FC_IO_ENGINE must be Sync or Async (got "${ioEngine}")`);
	return createFirecrackerBackend({
		arch,
		hugePages,
		ioEngine,
		scope: scopeSetting === "on" || (scopeSetting === "auto" && hasSystemd()) ? {} : null,
		dir,
		kernelPath: env.WORKSPACE_HOST_FC_KERNEL || join(dir, "images", "vmlinux"),
		firecrackerBin: env.WORKSPACE_HOST_FC_BIN || "firecracker",
		jailer: jailerOn
			? {
					bin: env.WORKSPACE_HOST_FC_JAILER_BIN || "jailer",
					uid: Number(env.WORKSPACE_HOST_FC_JAILER_UID ?? 10001),
					gid: Number(env.WORKSPACE_HOST_FC_JAILER_GID ?? 10001),
					chrootBase: join(dir, "j"),
				}
			: null,
		init: env.WORKSPACE_HOST_FC_INIT || undefined,
		dns: env.WORKSPACE_HOST_FC_DNS || undefined,
		blockedCidrs: (env.WORKSPACE_HOST_BLOCK_CIDRS ?? "").split(",").map((cidr) => cidr.trim()).filter(Boolean),
		balloon: env.WORKSPACE_HOST_FC_BALLOON !== "off",
		...rest,
	});
}

export { vmMemoryCapMiB } from "./firecracker-memory.mjs";
