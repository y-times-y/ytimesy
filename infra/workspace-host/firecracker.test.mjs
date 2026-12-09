// The Firecracker backend, against a fake host (firecracker-world.mjs): no VM, no root, no network.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { BACKEND_METHODS, assertBackend } from "./backend.mjs";
import { MIRROR_DIRECTORY, forkImageName, templateImageName } from "./docker.mjs";
import { createFirecrackerBackend, createFirecrackerBackendFromEnv } from "./firecracker.mjs";
import { layoutFor, shortId } from "./firecracker-disk.mjs";
import { backendOptions, createWorld } from "./firecracker-world.mjs";
import { GuestError } from "./guestd/client.mjs";
import { BASE_IMAGE_TAG, CHECKOUT_SCRIPT, CHECKPOINT_SCRIPT, EXEC_SCRIPT, READ_SCRIPT, WRITE_SCRIPT } from "./workspace-common.mjs";

const MIB = 1024 * 1024;
const ID = "ws-aaaaaaaa01";
const ID2 = "ws-aaaaaaaa02";
const spec = (id = ID, extra = {}) => ({ id, cpu: 2, memoryMiB: 4096, diskMiB: 16384, image: BASE_IMAGE_TAG, ...extra });

function setup(worldOptions, extra) {
	const world = createWorld(worldOptions);
	const backend = createFirecrackerBackend(backendOptions(world, extra));
	const calls = (kind) => world.log.filter((entry) => entry[0] === kind);
	const commands = (name) => world.log.filter((entry) => entry[0] === "run" && entry[1] === name).map((entry) => entry.slice(2));
	const guest = (what) => world.log.filter((entry) => entry[0] === "guest" && entry[1] === what);
	const config = async (index = 0) => {
		const vm = [...world.vms.values()][index];
		return vm.load();
	};
	return { world, backend, calls, commands, guest, config };
}

describe("the contract", () => {
	it("has every method, and reports itself as a Firecracker runtime", () => {
		const { backend } = setup();
		assertBackend(backend);
		for (const method of BACKEND_METHODS) assert.equal(typeof backend[method], "function", method);
		assert.equal(backend.kind, "firecracker");
		assert.equal(backend.runtime, "firecracker");
		assert.equal(backend.defaultImage, BASE_IMAGE_TAG);
	});
});

describe("create", () => {
	it("clones the base image copy-on-write, boots a VM and waits for the guest", async () => {
		const { world, backend, commands, calls, guest } = setup();
		await backend.create(spec());
		assert.deepEqual(commands("cp"), [["--reflink=auto", "--sparse=always", "--", "/fc/images/base.ext4", `/fc/vms/${ID}/rootfs.ext4`]]);
		assert.equal(calls("spawn").length, 1);
		assert.equal(calls("spawn")[0][1], "/usr/local/bin/firecracker");
		assert.ok(guest("ping").length >= 1, "waited for guestd to answer");
		const machine = await backend.inspect(ID);
		assert.deepEqual(machine, { id: ID, running: true, paused: false, cpu: 2, memoryMiB: 4096, diskMiB: 16384, forkImage: null });
		assert.equal(world.vms.size, 1);
	});

	it("tells Firecracker the machine's size, disk, network, vsock and kernel arguments", async () => {
		const { backend, config } = setup();
		await backend.create(spec(ID, { cpu: 2.5, memoryMiB: 8192 }));
		const vm = await config();
		const layout = layoutFor(ID, { dir: "/fc", kernelPath: "/fc/images/vmlinux", jailer: null });
		assert.deepEqual(vm["machine-config"], { vcpu_count: 3, mem_size_mib: 8192, smt: false });
		assert.deepEqual(vm.drives, [{ drive_id: "rootfs", path_on_host: layout.rootfs, is_root_device: true, is_read_only: false }]);
		assert.deepEqual(vm["network-interfaces"], [{ iface_id: "eth0", guest_mac: "06:00:0a:c8:00:00", host_dev_name: "fc0" }]);
		assert.deepEqual(vm.vsock, { guest_cid: 3, uds_path: layout.vsock });
		assert.equal(vm["boot-source"].kernel_image_path, "/fc/images/vmlinux");
		const args = vm["boot-source"].boot_args;
		for (const piece of ["reboot=k", "panic=1", "pci=off", "init=/sbin/ytimesy-init", "ytimesy.hostname=workspace", "ytimesy.ip=10.200.0.2/30", "ytimesy.gw=10.200.0.1", "ytimesy.dns=1.1.1.1"])
			assert.ok(args.includes(piece), `${piece} in ${args}`);
		assert.deepEqual(vm.balloon, { amount_mib: 0, deflate_on_oom: true, stats_polling_interval_s: 0 });
	});

	it("starts Firecracker with the API socket, config file and id", async () => {
		const { backend, calls } = setup();
		await backend.create(spec());
		const layout = layoutFor(ID, { dir: "/fc", kernelPath: "/fc/images/vmlinux", jailer: null });
		assert.deepEqual(calls("spawn")[0].slice(2), ["--api-sock", layout.api, "--config-file", layout.config, "--id", `fc${shortId(ID)}`]);
	});

	it("makes the tap and the host firewall before the first boot, and the firewall only once", async () => {
		const { backend, commands, calls } = setup();
		await backend.create(spec());
		await backend.create(spec(ID2));
		assert.deepEqual(commands("ip").slice(0, 3), [
			["tuntap", "add", "dev", "fc0", "mode", "tap"],
			["addr", "replace", "10.200.0.1/30", "dev", "fc0"],
			["link", "set", "fc0", "up"],
		]);
		assert.equal(commands("sysctl").length, 1);
		assert.ok(commands("ip").some((args) => args.includes("fc1")), "the second machine has its own tap");
		assert.equal(calls("spawn").length, 2);
	});

	it("grows a disk that is smaller than asked, and never shrinks one that is bigger", async () => {
		const { backend, commands } = setup();
		await backend.create(spec(ID, { diskMiB: 20480 }));
		const grown = commands("truncate")[0][2];
		assert.match(grown, /^\/fc\/grown\/base-20480m-\d+-\d+\.ext4\.partial$/, "grown once, beside the images, then reflinked");
		assert.deepEqual(commands("truncate"), [["-s", "20480M", grown]]);
		assert.deepEqual(commands("e2fsck"), [["-fp", grown]]);
		assert.deepEqual(commands("resize2fs"), [[grown]]);
		assert.deepEqual(commands("cp").at(-1).slice(-2), [grown.replace(/\.partial$/, ""), `/fc/vms/${ID}/rootfs.ext4`]);

		const same = setup();
		await same.backend.create(spec(ID, { diskMiB: 8192 }));
		assert.deepEqual(same.commands("truncate"), [], "the base image is already 16 GiB: nothing to grow, nothing shrunk");
	});

	it("grows a disk once per size however many machines are created at once, then clones the grown copy", async () => {
		const { world, backend, commands } = setup();
		await Promise.all([backend.create(spec(ID, { diskMiB: 20480 })), backend.create(spec(ID2, { diskMiB: 20480 }))]);
		await backend.create(spec("ws-aaaaaaaa03", { diskMiB: 20480 }));
		assert.equal(commands("truncate").length, 1, "one grow for three machines");
		assert.equal(commands("e2fsck").length, 1);
		const grown = world.fs.entries.keys().find?.((key) => key.startsWith("/fc/grown/")) ?? [...world.fs.entries.keys()].find((key) => key.startsWith("/fc/grown/"));
		assert.ok(grown && !grown.endsWith(".partial"));
		const sources = commands("cp").map((args) => args.at(-2));
		assert.equal(sources.filter((source) => source === grown).length, 3, "every machine's disk is a clone of the grown copy");
		await backend.create(spec("ws-aaaaaaaa04", { diskMiB: 24576 }));
		assert.equal(commands("truncate").length, 2, "another size, another grown copy");
	});

	it("makes /workspace the agent's, as the Docker backend does", async () => {
		const { backend, guest } = setup();
		await backend.create(spec());
		const exec = guest("exec").find((entry) => entry[2].argv?.[0] === "install");
		assert.deepEqual(exec[2].argv, ["install", "-d", "-o", "agent", "-g", "agent", "/workspace"]);
		assert.equal(exec[2].user, "root");
	});

	it("starts from a template, and moves a fork's disk into the fork instead of copying it", async () => {
		const { world, backend, commands } = setup({ files: { "/fc/images/base.ext4": 16384 * MIB, "/fc/images/vmlinux": 20 * MIB, "/fc/templates/project-abc12345.ext4": 17000 * MIB, [`/fc/forks/${ID2}.ext4`]: 16384 * MIB } });
		await backend.create(spec(ID, { image: templateImageName("project-abc12345") }));
		assert.deepEqual(commands("cp")[0].slice(-2), ["/fc/templates/project-abc12345.ext4", `/fc/vms/${ID}/rootfs.ext4`]);

		await backend.create(spec(ID2, { image: forkImageName(ID2) }), forkImageName(ID2));
		assert.equal(world.fs.has(`/fc/forks/${ID2}.ext4`), false, "moved, not copied");
		assert.equal(world.fs.has(`/fc/vms/${ID2}/rootfs.ext4`), true);
		assert.equal((await backend.inspect(ID2)).forkImage, forkImageName(ID2));
		await backend.removeImage(forkImageName(ID2));
	});

	it("refuses an image this host cannot start from", async () => {
		const { backend } = setup();
		await assert.rejects(backend.create(spec(ID, { image: "ubuntu:24.04" })), (error) => error.status === 400 && /image/.test(error.message));
		assert.equal(await backend.inspect(ID), null);
	});

	it("says so when the base image has not been built on this host", async () => {
		const { backend } = setup({ files: { "/fc/images/vmlinux": 20 * MIB } });
		await assert.rejects(backend.create(spec()), (error) => error.status === 503 && /base image/.test(error.message));
	});

	it("cleans up everything when the guest never comes up", async () => {
		const { world, backend, commands } = setup({ bootsAfterPings: 1_000_000 }, { bootTimeoutMs: 50, sleep: async () => {}, now: (() => { let t = 0; return () => (t += 30); })() });
		await assert.rejects(backend.create(spec()), (error) => error.status === 503 && /did not (come up|boot)/.test(error.message));
		assert.equal([...world.vms.values()].every((vm) => !vm.alive), true, "the VM is killed");
		assert.equal(world.fs.has(`/fc/vms/${ID}`), false);
		assert.ok(commands("ip").some((args) => args[0] === "link" && args[1] === "del"));
		assert.equal(await backend.inspect(ID), null);
	});

	it("gives each machine its own slot, and reuses a freed one", async () => {
		const { backend, config } = setup();
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		const second = await config(1);
		assert.match(second["boot-source"].boot_args, /ytimesy\.ip=10\.200\.0\.6\/30/);
		await backend.remove(ID);
		await backend.create(spec("ws-aaaaaaaa03"));
		const third = await config(2);
		assert.match(third["boot-source"].boot_args, /ytimesy\.ip=10\.200\.0\.2\/30/, "slot 0 is free again");
	});

	it("reports a missing guest kernel as a 503", async () => {
		const { backend } = setup({ files: { "/fc/images/base.ext4": 16384 * MIB } });
		await assert.rejects(backend.create(spec()), (error) => error.status === 503 && /kernel/.test(error.message));
	});
});

describe("lifecycle", () => {
	it("pauses after syncing the disk, and resumes with the clock set", async () => {
		const { world, backend, guest, calls } = setup();
		await backend.create(spec());
		world.log.length = 0;
		await backend.pause(ID);
		assert.deepEqual(
			world.log.filter((entry) => entry[1] === "sync" || entry[1] === "PATCH").map((entry) => entry.slice(0, 3).join(" ")),
			["guest sync", "api PATCH /vm"],
			"the disk is synced before memory freezes",
		);
		assert.equal(JSON.parse(calls("api").find((entry) => entry[2] === "/vm")[3]).state, "Paused");
		assert.deepEqual(await backend.inspect(ID), { id: ID, running: true, paused: true, cpu: 2, memoryMiB: 4096, diskMiB: 16384, forkImage: null });

		world.log.length = 0;
		await backend.unpause(ID);
		assert.equal(JSON.parse(calls("api").find((entry) => entry[2] === "/vm")[3]).state, "Resumed");
		assert.equal(guest("setclock").length, 1);
		assert.equal((await backend.inspect(ID)).paused, false);
	});

	it("does nothing to resume a machine that is not paused, so the idle reaper can call it on any machine", async () => {
		const { world, backend, calls } = setup();
		await backend.create(spec());
		world.log.length = 0;
		await backend.unpause(ID);
		assert.equal(calls("api").filter((entry) => entry[1] === "PATCH").length, 0);
		await backend.stop(ID);
		await backend.unpause(ID);
	});

	it("pauses a machine that is already paused without error", async () => {
		const { backend } = setup();
		await backend.create(spec());
		await backend.pause(ID);
		await backend.pause(ID);
		assert.equal((await backend.inspect(ID)).paused, true);
	});

	it("stops through the guest, keeps the disk, and starts again from the same disk", async () => {
		const { world, backend, guest, calls } = setup();
		await backend.create(spec());
		await backend.stop(ID);
		assert.equal(guest("shutdown").length, 1);
		assert.equal((await backend.inspect(ID)).running, false);
		assert.deepEqual(await backend.residentIds(), []);
		assert.deepEqual(await backend.listIds(), [ID]);
		assert.equal(world.fs.has(`/fc/vms/${ID}/rootfs.ext4`), true);

		await backend.start(ID);
		assert.equal(calls("spawn").length, 2, "a cold boot");
		assert.equal((await backend.inspect(ID)).running, true);
		assert.deepEqual(await backend.residentIds(), [ID]);
	});

	it("kills a machine that does not power off within the grace period", async () => {
		const { world, backend, calls } = setup();
		await backend.create(spec());
		world.shutdownLeavesVmRunning = true;
		await backend.stop(ID);
		assert.equal(calls("kill").length, 1);
		assert.equal(calls("kill")[0][2], "SIGKILL");
		assert.equal((await backend.inspect(ID)).running, false);
	});

	it("thaws a paused machine before stopping it", async () => {
		const { backend, calls } = setup();
		await backend.create(spec());
		await backend.pause(ID);
		await backend.stop(ID);
		assert.ok(calls("api").some((entry) => entry[2] === "/vm" && entry[3].includes("Resumed")));
		assert.equal((await backend.inspect(ID)).running, false);
	});

	it("starts a machine that is paused by resuming it, and a running one by doing nothing", async () => {
		const { backend, calls } = setup();
		await backend.create(spec());
		await backend.start(ID);
		assert.equal(calls("spawn").length, 1);
		await backend.pause(ID);
		await backend.start(ID);
		assert.equal((await backend.inspect(ID)).paused, false);
	});

	it("removes the machine, its tap and its disk, and removing twice is fine", async () => {
		const { world, backend, commands } = setup();
		await backend.create(spec());
		await backend.remove(ID);
		assert.equal(world.fs.has(`/fc/vms/${ID}`), false);
		assert.equal(await backend.inspect(ID), null);
		assert.deepEqual(await backend.listIds(), []);
		assert.ok(commands("ip").some((args) => args.join(" ") === "link del fc0"));
		await backend.remove(ID);
	});

	it("reports a machine that does not exist as null, and refuses to start or stop it", async () => {
		const { backend } = setup();
		assert.equal(await backend.inspect(ID), null);
		await assert.rejects(backend.start(ID), (error) => error.status === 404);
		await assert.rejects(backend.pause(ID), (error) => error.status === 404);
	});

	it("tells a machine that crashed from one that was stopped: both are not running, and start boots it", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		for (const vm of world.vms.values()) vm.alive = false;
		assert.equal((await backend.inspect(ID)).running, false);
		await backend.start(ID);
		assert.equal((await backend.inspect(ID)).running, true);
	});
});

describe("crash recovery", () => {
	it("rebuilds its machines from the state directory and the processes still alive", async () => {
		const first = setup();
		await first.backend.create(spec(ID));
		await first.backend.create(spec(ID2));
		await first.backend.stop(ID2);
		// The agent restarts: a new backend over the same disk, with the first machine's process still alive.
		const second = createFirecrackerBackend(backendOptions(first.world));
		assert.deepEqual((await second.listIds()).sort(), [ID, ID2]);
		assert.deepEqual(await second.residentIds(), [ID]);
		assert.equal((await second.inspect(ID)).running, true);
		assert.equal((await second.inspect(ID2)).running, false);
		await second.create(spec("ws-aaaaaaaa03"));
		const vm = [...first.world.vms.values()].at(-1);
		assert.match((await vm.load())["boot-source"].boot_args, /ytimesy\.ip=10\.200\.0\.10\/30/, "slots 0 and 1 are taken, so the new machine is slot 2");
	});

	it("does not take a recycled process id for a live machine", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		const [vm] = world.vms.values();
		world.readProc = async () => "bash\0-c\0sleep";
		const second = createFirecrackerBackend(backendOptions(world, { readProc: world.readProc }));
		assert.equal(vm.alive, true);
		assert.equal((await second.inspect(ID)).running, false, "a process that is not Firecracker is not the machine");
	});
});

describe("work in a machine", () => {
	it("runs a command as the agent through the same script the Docker backend uses, secrets on stdin", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		world.guestExec = () => ({ stdout: Buffer.from("hi\n"), exitCode: 0 });
		const result = await backend.exec(ID, { command: "echo hi", cwd: "/workspace/app", timeoutMs: 5000, env: { TOKEN: "s3cret" } });
		const [, , request, stdin] = guest("exec").at(-1);
		assert.deepEqual(request.argv, ["bash", "-c", EXEC_SCRIPT, "workspace-exec", "echo hi", "/workspace/app"]);
		assert.equal(request.user, "agent");
		assert.equal(request.cwd, "/workspace");
		assert.equal(request.timeoutMs, 5000);
		assert.equal(request.maxOutputBytes, 8 * 1024 * 1024);
		assert.equal(stdin, "TOKEN=s3cret\0");
		assert.ok(!JSON.stringify(request).includes("s3cret"), "the secret is not in the request");
		assert.deepEqual({ ...result, stdout: result.stdout.toString() }, { stdout: "hi\n", stderr: Buffer.alloc(0), exitCode: 0, killed: false, truncated: false, stdoutTruncated: false });
	});

	it("reports a command killed at its deadline as killed", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.guestExec = () => ({ exitCode: null, timedOut: true });
		const result = await backend.exec(ID, { command: "sleep 99", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.equal(result.killed, true);
		assert.equal(result.exitCode, 124);
	});

	it("flags truncated output without failing the command", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.guestExec = () => ({ stdout: Buffer.from("x"), truncated: true, stdoutTruncated: true });
		const result = await backend.exec(ID, { command: "yes", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.equal(result.truncated, true);
		assert.equal(result.stdoutTruncated, true);
		assert.equal(result.exitCode, 0);
	});

	it("answers exit 127 with the reason when the guest cannot be reached, as a missing docker does", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.guestExec = () => new GuestError("transport", "cannot connect to the guest");
		const result = await backend.exec(ID, { command: "ls", cwd: "/workspace", timeoutMs: 1000, env: {} });
		assert.equal(result.exitCode, 127);
		assert.match(result.stderr.toString(), /cannot connect to the guest/);
		assert.equal(result.killed, false);
	});

	it("reads a file, passing exit code 3 (no such file) through", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		world.guestExec = () => ({ stdout: Buffer.from("data"), exitCode: 0 });
		const read = await backend.readFile(ID, "/workspace/a.txt");
		assert.equal(read.stdout.toString(), "data");
		const [, , request] = guest("exec").at(-1);
		assert.deepEqual(request.argv, ["bash", "-c", READ_SCRIPT, "workspace-script", "/workspace/a.txt"]);
		assert.equal(request.maxOutputBytes, 32 * 1024 * 1024);
		world.guestExec = () => ({ exitCode: 3 });
		assert.equal((await backend.readFile(ID, "/workspace/none")).exitCode, 3);
	});

	it("writes a file with its bytes on stdin and the mode as an octal argument, and fails loudly when it cannot", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		await backend.writeFile(ID, { path: "/workspace/x.sh", bytes: Buffer.from("#!/bin/sh\n"), mode: 0o755 });
		const [, , request, stdin] = guest("exec").at(-1);
		assert.deepEqual(request.argv, ["bash", "-c", WRITE_SCRIPT, "workspace-script", "/workspace/x.sh", "0755"]);
		assert.equal(stdin, "#!/bin/sh\n");
		world.guestExec = () => ({ exitCode: 1, stderr: Buffer.from("disk full") });
		await assert.rejects(backend.writeFile(ID, { path: "/workspace/y", bytes: Buffer.from("y") }), /write failed: disk full/);
	});

	it("checks a repository out with the token on stdin only, using the host's mirror when there is one", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		await backend.checkout(ID, { url: "https://github.com/o/r.git", ref: "main", token: "ghp_secret", wipRef: "refs/ytimesy/wip" }, { mirrored: true });
		const [, , request, stdin] = guest("exec").at(-1);
		assert.deepEqual(request.argv, ["bash", "-c", CHECKOUT_SCRIPT, "workspace-script", "https://github.com/o/r.git", "main", "refs/ytimesy/wip", MIRROR_DIRECTORY]);
		assert.equal(request.timeoutMs, 900_000);
		assert.match(stdin, /GIT_CONFIG_COUNT=1\0/);
		assert.ok(!JSON.stringify(request).includes("ghp_secret"));
		await backend.checkout(ID, { url: "https://github.com/o/r.git", ref: "main" }, { mirrored: false });
		assert.equal(guest("exec").at(-1)[2].argv.length, 7, "no mirror argument");
		world.guestExec = () => ({ exitCode: 128, stderr: Buffer.from("fatal: not found") });
		await assert.rejects(backend.checkout(ID, { url: "https://github.com/o/r.git", ref: "main" }, { mirrored: false }), /checkout failed: fatal: not found/);
	});

	it("checkpoints and returns the machine's own answer", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		world.guestExec = () => ({ stdout: Buffer.from("commit abc\npushed\n") });
		const result = await backend.checkpoint(ID, { remote: "https://github.com/o/r.git", ref: "wip", token: "t0k", message: "save" });
		assert.equal(result.stdout.toString(), "commit abc\npushed\n");
		const [, , request, stdin] = guest("exec").at(-1);
		assert.deepEqual(request.argv, ["bash", "-c", CHECKPOINT_SCRIPT, "workspace-script", "https://github.com/o/r.git", "wip", "save"]);
		assert.equal(request.timeoutMs, 600_000);
		assert.match(stdin, /GIT_CONFIG_COUNT/);
	});

	it("copies the host's mirror into the guest as the agent, and removes it as root, never failing", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		await backend.copyMirrorIn(ID, "/var/cache/mirror/abc");
		assert.equal(world.tar[0].dir, MIRROR_DIRECTORY);
		assert.equal(world.tar[0].bytes, "tar of /var/cache/mirror/abc");
		assert.equal(world.tar[0].options.user, "agent");
		await backend.removeMirror(ID);
		assert.deepEqual(guest("exec").at(-1)[2].argv, ["rm", "-rf", "--", MIRROR_DIRECTORY]);
		world.guestExec = () => new GuestError("transport", "gone");
		await backend.removeMirror(ID);
	});

	it("leaves /tmp to the disk copy: a fork carries it already", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		await backend.create(spec(ID2));
		world.log.length = 0;
		await backend.copyScratch(ID, ID2);
		assert.deepEqual(world.log, []);
	});
});

describe("forks and templates", () => {
	it("captures a running machine: sync, freeze, copy the disk, thaw", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.log.length = 0;
		const image = await backend.commitFork(ID, ID2, { pauseFirst: true });
		assert.equal(image, forkImageName(ID2));
		const steps = world.log.map((entry) => (entry[0] === "run" ? `run ${entry[1]}` : entry.slice(0, 3).join(" ")));
		assert.deepEqual(
			steps.filter((step) => /guest sync|api PATCH \/vm|run cp|guest setclock/.test(step)),
			["guest sync", "api PATCH /vm", "run cp", "api PATCH /vm", "guest setclock"],
		);
		assert.deepEqual(world.log.filter((entry) => entry[0] === "run" && entry[1] === "cp")[0].slice(2), ["--reflink=auto", "--sparse=always", "--", `/fc/vms/${ID}/rootfs.ext4`, `/fc/forks/${ID2}.ext4`]);
		assert.equal((await backend.inspect(ID)).paused, false, "the parent carries on");
	});

	it("copies a machine that is already paused without touching it", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		await backend.pause(ID);
		world.log.length = 0;
		await backend.commitFork(ID, ID2, { pauseFirst: false });
		assert.equal(world.log.filter((entry) => entry[0] === "api").length, 0);
		assert.equal((await backend.inspect(ID)).paused, true);
	});

	it("thaws the parent and removes the partial copy when the copy fails", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.failCommand = (command) => (command === "cp" ? { stdout: Buffer.alloc(0), stderr: Buffer.from("no space left"), exitCode: 1 } : undefined);
		await assert.rejects(backend.commitFork(ID, ID2, { pauseFirst: true }), /no space left/);
		assert.equal((await backend.inspect(ID)).paused, false);
		assert.equal(world.fs.has(`/fc/forks/${ID2}.ext4`), false);
	});

	it("keeps a template by writing it beside, then replacing the old one in one step", async () => {
		const { world, backend, commands } = setup();
		await backend.create(spec());
		const image = await backend.commitTemplate(ID, "project-abc12345", { pauseFirst: true });
		assert.equal(image, templateImageName("project-abc12345"));
		assert.equal(world.fs.has("/fc/templates/project-abc12345.ext4"), true);
		assert.ok(commands("cp").at(-1).at(-1).endsWith(".tmp"), "copied to a temporary name first");
		assert.equal(world.fs.has("/fc/templates/project-abc12345.ext4.tmp"), false);
		await backend.commitTemplate(ID, "project-abc12345", { pauseFirst: true });
		assert.equal((await backend.templates()).length, 1);
	});

	it("lists and removes templates", async () => {
		const { backend } = setup();
		await backend.create(spec());
		await backend.commitTemplate(ID, "project-abc12345", { pauseFirst: true });
		const [template] = await backend.templates();
		assert.equal(template.name, "project-abc12345");
		assert.match(template.size, /^\d+(\.\d)?(MB|GB)$/);
		assert.match(template.createdAt, /^\d{4}-\d\d-\d\dT/);
		assert.equal(await backend.removeTemplate("project-abc12345"), true);
		assert.equal(await backend.removeTemplate("project-abc12345"), false);
		assert.deepEqual(await backend.templates(), []);
	});

	it("never throws when an image is already gone", async () => {
		const { backend } = setup();
		await backend.removeImage(forkImageName("ws-nonexistent1"));
		await backend.removeImage("ubuntu:24.04");
	});
});

describe("observation", () => {
	it("reports CPU as the share of one core used since the last look", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		const [vm] = world.vms.values();
		world.procStat.set(vm.pid, { utime: 100, stime: 20, starttime: 0 });
		world.uptime = 10;
		const first = await backend.cpuPercentages();
		// Since boot: 120 ticks (1.2 s) of 10 s.
		assert.equal(Math.round(first.get(ID)), 12);
		world.procStat.set(vm.pid, { utime: 150, stime: 30, starttime: 0 });
		let clock = 0;
		const second = createFirecrackerBackend(backendOptions(world, { now: () => (clock += 2000) }));
		await second.cpuPercentages();
		world.procStat.set(vm.pid, { utime: 250, stime: 30, starttime: 0 });
		const next = await second.cpuPercentages();
		assert.equal(Math.round(next.get(ID)), 50, "100 ticks (1 s) in 2 s");
	});

	it("leaves a machine out when its process cannot be read", async () => {
		const { backend } = setup();
		await backend.create(spec());
		assert.equal((await backend.cpuPercentages()).size, 0);
	});

	it("gives the guest's address while it runs, and none otherwise", async () => {
		const { backend } = setup();
		await backend.create(spec());
		assert.equal(await backend.address(ID), "10.200.0.2");
		await backend.stop(ID);
		assert.equal(await backend.address(ID), null);
		assert.equal(await backend.address("ws-nonexistent1"), null);
	});

	it("reports free disk where the machines live, in MiB", async () => {
		const { backend } = setup();
		assert.equal(await backend.diskFreeMiB(), 600_000);
	});

	it("inflates the balloon to take memory back from a machine", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		await backend.setBalloon(ID, 1024);
		assert.equal([...world.vms.values()][0].balloon, 1024);
	});
});

describe("terminals and relays", () => {
	it("opens a terminal as the agent in the right directory and size, and resizes and hangs it up by session", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		const child = backend.spawnPty(ID, { session: "sess-1", cols: 100, rows: 30, cwd: "/workspace/app", command: "exec bash -i" });
		await child.opened;
		const [, , request] = guest("pty").at(-1);
		assert.deepEqual(request, { command: "exec bash -i", cwd: "/workspace/app", cols: 100, rows: 30, user: "agent", env: { SHELL: "/bin/bash" } });
		await backend.resizePty(ID, "sess-1", 120, 40);
		await backend.hangupPty(ID, "sess-1", true);
		assert.deepEqual(world.lastPty.sent, ["resize 120x40", "kill SIGHUP"]);
		await backend.resizePty(ID, "sess-1", 80, 24);
		await backend.hangupPty(ID, "sess-1", false);
	});

	it("only cleans up a terminal that already exited", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		const child = backend.spawnPty(ID, { session: "sess-2", cols: 80, rows: 24, cwd: "/workspace", command: "exec bash -i" });
		await child.opened;
		await backend.hangupPty(ID, "sess-2", false);
		assert.deepEqual(world.lastPty.sent, []);
	});

	it("relays to a port on the guest's loopback", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		const child = backend.spawnRelay(ID, 3000);
		await child.opened;
		assert.equal(guest("connect").at(-1)[2], 3000);
		assert.ok(world.lastRelay);
	});
});

describe("jailer", () => {
	it("starts the VMM through the jailer, with everything it touches inside the jail", async () => {
		const jailer = { bin: "/usr/local/bin/jailer", uid: 990, gid: 991, chrootBase: "/fc/j" };
		const { world, backend, calls, commands } = setup(undefined, { jailer });
		await backend.create(spec());
		const jailId = `fc${shortId(ID)}`;
		const [spawn] = calls("spawn");
		assert.equal(spawn[1], "/usr/local/bin/jailer");
		assert.deepEqual(spawn.slice(2), ["--id", jailId, "--exec-file", "/usr/local/bin/firecracker", "--uid", "990", "--gid", "991", "--chroot-base-dir", "/fc/j", "--", "--config-file", "/config.json", "--api-sock", "/run/firecracker.socket"]);
		assert.equal(world.fs.has(`/fc/j/firecracker/${jailId}/root/rootfs.ext4`), true);
		assert.equal(world.fs.has(`/fc/j/firecracker/${jailId}/root/vmlinux`), true, "the kernel is linked into the jail");
		assert.equal(world.fs.has(`/fc/j/firecracker/${jailId}/root/config.json`), true);
		assert.deepEqual(commands("ip")[0], ["tuntap", "add", "dev", "fc0", "mode", "tap", "user", "990", "group", "991"]);
		const vm = world.vms.values().next().value;
		const seen = JSON.parse((await world.fs.readFile(`/fc/j/firecracker/${jailId}/root/config.json`)).toString());
		assert.equal(seen["boot-source"].kernel_image_path, "/vmlinux");
		assert.equal(seen.drives[0].path_on_host, "/rootfs.ext4");
		assert.equal(seen.vsock.uds_path, "/v.sock");
		assert.equal(vm.alive, true);
		await backend.remove(ID);
		assert.equal(world.fs.has(`/fc/j/firecracker/${jailId}`), false);
	});
});

describe("preflight", () => {
	const files = { "/fc/images/base.ext4": 16384 * MIB, "/fc/images/vmlinux": 20 * MIB, "/dev/kvm": 0 };

	it("passes on a host that has KVM, Firecracker, a kernel and the base image, and prepares the network", async () => {
		const { backend, commands } = setup({ files });
		await backend.preflight();
		assert.equal(commands("sysctl").length, 1);
		assert.deepEqual(commands("/usr/local/bin/firecracker"), [["--version"]]);
	});

	it("names what is missing", async () => {
		await assert.rejects(setup({ files: { "/fc/images/base.ext4": 16384 * MIB, "/fc/images/vmlinux": 20 * MIB } }).backend.preflight(), /\/dev\/kvm is missing.*nested virtualization/);
		const { world, backend } = setup({ files });
		world.failCommand = (command) => (command === "/usr/local/bin/firecracker" ? { stdout: Buffer.alloc(0), stderr: Buffer.from("bad ELF"), exitCode: 127 } : undefined);
		await assert.rejects(backend.preflight(), /does not run: bad ELF/);
		const noKernel = setup({ files: { "/fc/images/base.ext4": MIB, "/dev/kvm": 0 } });
		await assert.rejects(noKernel.backend.preflight(), /guest kernel is missing at \/fc\/images\/vmlinux/);
		const noBase = setup({ files: { "/fc/images/vmlinux": MIB, "/dev/kvm": 0 } });
		await assert.rejects(noBase.backend.preflight(), /base image is missing at \/fc\/images\/base\.ext4/);
	});
});

describe("configuration from the environment", () => {
	it("reads its directory, blocked ranges and balloon setting from WORKSPACE_HOST_FC_* names", async () => {
		const world = createWorld();
		const backend = createFirecrackerBackendFromEnv(
			{ WORKSPACE_HOST_FC_DIR: "/fc", WORKSPACE_HOST_BLOCK_CIDRS: "172.31.0.0/16, 10.0.0.0/8", WORKSPACE_HOST_FC_BALLOON: "off", WORKSPACE_HOST_FC_DNS: "9.9.9.9", WORKSPACE_HOST_FC_INIT: "/init" },
			backendOptions(world),
		);
		await backend.create(spec());
		const specs = world.log.filter((entry) => entry[1] === "iptables" && entry.includes("-A")).map((entry) => entry.slice(2).join(" "));
		assert.ok(specs.some((line) => line.includes("-d 172.31.0.0/16 -j DROP")));
		assert.ok(specs.some((line) => line.includes("-d 10.0.0.0/8 -j DROP")));
		const vm = await [...world.vms.values()][0].load();
		assert.equal(vm.balloon, undefined);
		assert.match(vm["boot-source"].boot_args, /init=\/init .*ytimesy\.dns=9\.9\.9\.9/);
	});

	it("turns the jailer on with WORKSPACE_HOST_FC_JAILER=1, under the state directory", async () => {
		const world = createWorld();
		const backend = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_DIR: "/fc", WORKSPACE_HOST_FC_JAILER: "1", WORKSPACE_HOST_FC_JAILER_UID: "990", WORKSPACE_HOST_FC_JAILER_GID: "991" }, backendOptions(world));
		await backend.create(spec());
		const [spawn] = world.log.filter((entry) => entry[0] === "spawn");
		assert.equal(spawn[1], "jailer");
		assert.deepEqual(spawn.slice(spawn.indexOf("--uid"), spawn.indexOf("--uid") + 6), ["--uid", "990", "--gid", "991", "--chroot-base-dir", "/fc/j"]);
	});
});

describe("tuning: huge pages and the disk io engine", () => {
	it("changes nothing by default: no huge pages, no io_engine, the balloon on", async () => {
		const { backend, config } = setup();
		await backend.create(spec());
		const vm = await config();
		assert.equal("huge_pages" in vm["machine-config"], false);
		assert.equal("io_engine" in vm.drives[0], false);
		assert.deepEqual(vm.balloon, { amount_mib: 0, deflate_on_oom: true, stats_polling_interval_s: 0 });
	});

	it("backs guest memory with 2M huge pages with WORKSPACE_HOST_FC_HUGEPAGES=2M, and drops the balloon (hugetlbfs memory cannot be handed back)", async () => {
		const world = createWorld();
		const backend = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_DIR: "/fc", WORKSPACE_HOST_FC_HUGEPAGES: "2M" }, backendOptions(world));
		await backend.create(spec(ID, { memoryMiB: 8192 }));
		const vm = await [...world.vms.values()][0].load();
		assert.deepEqual(vm["machine-config"], { vcpu_count: 2, mem_size_mib: 8192, smt: false, huge_pages: "2M" });
		assert.equal(vm.balloon, undefined);
	});

	it("asks for the async (io_uring) disk engine with WORKSPACE_HOST_FC_IO_ENGINE=Async", async () => {
		const world = createWorld();
		const backend = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_DIR: "/fc", WORKSPACE_HOST_FC_IO_ENGINE: "Async" }, backendOptions(world));
		await backend.create(spec());
		const vm = await [...world.vms.values()][0].load();
		assert.equal(vm.drives[0].io_engine, "Async");
		assert.ok(vm.balloon, "the balloon stays on");
	});

	it("accepts the explicit defaults (None, Sync) as no tuning, and refuses any other value at start-up", () => {
		const world = createWorld();
		assert.doesNotThrow(() => createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_HUGEPAGES: "None", WORKSPACE_HOST_FC_IO_ENGINE: "Sync" }, backendOptions(world)));
		assert.throws(() => createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_HUGEPAGES: "1G" }, backendOptions(world)), /WORKSPACE_HOST_FC_HUGEPAGES/);
		assert.throws(() => createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_IO_ENGINE: "uring" }, backendOptions(world)), /WORKSPACE_HOST_FC_IO_ENGINE/);
	});

	it("reserves a whole machine's memory from the huge page pool when admitting, not the small footprint", () => {
		const meminfo = "MemTotal: 65000000 kB\nMemAvailable: 9000000 kB\nHugePages_Total: 24000\nHugePages_Free: 20000\nHugepagesize: 2048 kB\n";
		const world = createWorld();
		const huge = createFirecrackerBackend(backendOptions(world, { hugePages: "2M", readMeminfo: () => meminfo, defaultMachineMiB: 8192 }));
		assert.deepEqual(huge.memoryAdmission(), { availableMiB: 40_000, perWorkspaceMiB: 8192 });
	});

	it("says no memory is available when the pool is not there (nothing reserved on this host)", () => {
		const world = createWorld();
		const huge = createFirecrackerBackend(backendOptions(world, { hugePages: "2M", readMeminfo: () => "MemAvailable: 9000000 kB\n" }));
		assert.deepEqual(huge.memoryAdmission(), { availableMiB: 0, perWorkspaceMiB: 8192 });
	});
});

describe("memory policy (the 100-user test OOM, 2026-12-06)", () => {
	const meminfo = (availableMiB, totalMiB = 63_256) => `MemTotal: ${totalMiB * 1024} kB\nMemAvailable: ${availableMiB * 1024} kB\n`;

	it("reads 64 slots on a 64 GiB host with nothing running (900 MiB each, 8% host reserve)", () => {
		const { backend } = setup(undefined, { readMeminfo: () => meminfo(62_000) });
		const view = backend.memoryAdmission();
		assert.equal(view.perWorkspaceMiB, 900);
		assert.equal(Math.floor(view.availableMiB / view.perWorkspaceMiB), 64);
	});

	it("counts each running machine at its reservation, a booting one too, and not a stopped one", async () => {
		const { backend } = setup(undefined, { readMeminfo: () => meminfo(60_000) });
		const empty = backend.memoryAdmission().availableMiB;
		await backend.create(spec(ID));
		await backend.create(spec(ID2));
		assert.equal(empty - backend.memoryAdmission().availableMiB, 2 * 900);
		await backend.stop(ID2);
		assert.equal(empty - backend.memoryAdmission().availableMiB, 900);
	});

	it("takes slots away from a machine that grew past its reservation, as the reaper's pass last read it", async () => {
		const { world, backend } = setup(undefined, { readMeminfo: () => meminfo(60_000) });
		await backend.create(spec(ID));
		const before = backend.memoryAdmission().availableMiB;
		world.rssMiB.set([...world.vms.values()][0].pid, 5000);
		await backend.cpuPercentages();
		assert.equal(before - backend.memoryAdmission().availableMiB, 5000 - 900);
	});

	it("admits nothing while the host's real MemAvailable is under 10 GiB, and reports the pressure for the reaper", async () => {
		const { backend } = setup(undefined, { readMeminfo: () => meminfo(9_000) });
		const view = backend.memoryAdmission();
		assert.equal(view.availableMiB, 0);
		assert.equal(view.pressure, "refuse");
		assert.equal(view.hostAvailableMiB, 9_000);
		assert.equal(view.shedBelowMiB, 12_288);
	});

	it("reclaims an idle machine: the guest trims, then the balloon takes what it reports free", async () => {
		const { world, backend, guest } = setup();
		await backend.create(spec());
		world.guestFreeMiB = 3000;
		const result = await backend.reclaim(ID);
		assert.deepEqual(result, { reclaimed: true, balloonMiB: 2744 });
		assert.equal(guest("trim").length, 1);
		assert.equal([...world.vms.values()][0].balloon, 2744);
	});

	it("deflates the balloon before the next call, once, and only when it was inflated", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		await backend.prepareUse(ID);
		assert.equal([...world.vms.values()][0].balloon, null, "nothing to hand back yet");
		await backend.reclaim(ID);
		assert.ok([...world.vms.values()][0].balloon > 0);
		await backend.prepareUse(ID);
		assert.equal([...world.vms.values()][0].balloon, 0);
		const patches = world.log.filter((entry) => entry[0] === "api" && entry[2] === "/balloon").length;
		await backend.prepareUse(ID);
		assert.equal(world.log.filter((entry) => entry[0] === "api" && entry[2] === "/balloon").length, patches, "no second deflate");
	});

	it("does not inflate under a call that arrived while the guest was trimming", async () => {
		const { world, backend } = setup();
		await backend.create(spec());
		world.duringTrim = async () => backend.prepareUse(ID);
		assert.deepEqual(await backend.reclaim(ID), { reclaimed: false, reason: "in use" });
		assert.equal([...world.vms.values()][0].balloon, null);
	});

	it("does nothing with the balloon off, with huge pages, for a stopped machine, or when the guest has little free", async () => {
		const off = setup(undefined, { balloon: false });
		await off.backend.create(spec());
		assert.equal((await off.backend.reclaim(ID)).reclaimed, false);
		assert.equal(off.guest("trim").length, 0);
		const huge = setup(undefined, { hugePages: "2M" });
		await huge.backend.create(spec());
		assert.equal((await huge.backend.reclaim(ID)).reclaimed, false);
		const stopped = setup();
		await stopped.backend.create(spec());
		await stopped.backend.stop(ID);
		assert.deepEqual(await stopped.backend.reclaim(ID), { reclaimed: false, reason: "not running" });
		const tight = setup();
		await tight.backend.create(spec());
		tight.world.guestFreeMiB = 300;
		assert.deepEqual(await tight.backend.reclaim(ID), { reclaimed: false, reason: "nothing to take" });
	});

	it("the kill switch WORKSPACE_HOST_FC_BALLOON=off still reads the reservation view", () => {
		const world = createWorld();
		const backend = createFirecrackerBackendFromEnv({ WORKSPACE_HOST_FC_BALLOON: "off" }, backendOptions(world, { readMeminfo: () => meminfo(62_000) }));
		assert.equal(typeof backend.memoryAdmission().availableMiB, "number");
	});
});
