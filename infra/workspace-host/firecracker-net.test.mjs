// Firecracker workspace networking: one /30 per machine out of a private /16, a tap device per machine,
// and host-wide firewall rules that keep machines apart from each other, from the host and from the
// instance metadata service.
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { NET, ensureHostNetwork, hostRules, slotAddresses, tapSetupCommands, tapTeardownCommands } from "./firecracker-net.mjs";

describe("slotAddresses", () => {
	it("gives each slot its own /30 with the host on .1 and the guest on .2", () => {
		assert.deepEqual(slotAddresses(0), { tap: "fc0", host: "10.200.0.1", guest: "10.200.0.2", mask: 30, mac: "06:00:0a:c8:00:00" });
		assert.equal(slotAddresses(1).host, "10.200.0.5");
		assert.equal(slotAddresses(1).guest, "10.200.0.6");
		assert.equal(slotAddresses(63).guest, "10.200.0.254");
		assert.equal(slotAddresses(64).host, "10.200.1.1");
		assert.equal(slotAddresses(NET.maxSlots - 1).guest, "10.200.255.254");
	});

	it("never repeats an address or a MAC across every slot", () => {
		const hosts = new Set();
		const macs = new Set();
		for (let slot = 0; slot < NET.maxSlots; slot += 1) {
			const { host, guest, mac, tap } = slotAddresses(slot);
			assert.ok(tap.length <= 15, "an interface name is at most 15 characters");
			hosts.add(host);
			hosts.add(guest);
			macs.add(mac);
		}
		assert.equal(hosts.size, NET.maxSlots * 2);
		assert.equal(macs.size, NET.maxSlots);
	});

	it("refuses a slot outside the range", () => {
		assert.throws(() => slotAddresses(-1), /slot/);
		assert.throws(() => slotAddresses(NET.maxSlots), /slot/);
		assert.throws(() => slotAddresses(1.5), /slot/);
	});
});

describe("tap commands", () => {
	it("creates the tap, addresses the host side and brings it up", () => {
		assert.deepEqual(tapSetupCommands(3), [
			["ip", ["tuntap", "add", "dev", "fc3", "mode", "tap"], { tolerate: /File exists|Device or resource busy/i }],
			["ip", ["addr", "replace", "10.200.0.13/30", "dev", "fc3"]],
			["ip", ["link", "set", "fc3", "up"]],
		]);
	});

	it("gives the tap to the jailer's user when there is one", () => {
		const [create] = tapSetupCommands(3, { uid: 990, gid: 991 });
		assert.deepEqual(create[1], ["tuntap", "add", "dev", "fc3", "mode", "tap", "user", "990", "group", "991"]);
	});

	it("removes the tap on teardown and tolerates one that is already gone", () => {
		assert.deepEqual(tapTeardownCommands(3), [["ip", ["link", "del", "fc3"], { tolerate: /Cannot find device|does not exist/i }]]);
	});
});

describe("hostRules", () => {
	const rules = hostRules({ blockedCidrs: ["172.31.0.0/16"] });

	it("drops machine-to-machine traffic before anything is allowed", () => {
		const forward = rules.filter((rule) => rule.chain === "YTIMESY-FC");
		assert.deepEqual(forward[0].spec, ["-i", "fc+", "-o", "fc+", "-j", "DROP"]);
	});

	it("blocks the link-local range (instance metadata, the VPC resolver) and every configured range", () => {
		const specs = rules.filter((rule) => rule.chain === "YTIMESY-FC").map((rule) => rule.spec.join(" "));
		assert.ok(specs.includes("-i fc+ -d 169.254.0.0/16 -j DROP"));
		assert.ok(specs.includes("-i fc+ -d 172.31.0.0/16 -j DROP"));
		assert.ok(specs.indexOf("-i fc+ -d 172.31.0.0/16 -j DROP") < specs.indexOf("-i fc+ -j ACCEPT"), "blocks come before the egress allow");
	});

	it("allows egress and the replies to it", () => {
		const specs = rules.filter((rule) => rule.chain === "YTIMESY-FC").map((rule) => rule.spec.join(" "));
		assert.ok(specs.includes("-i fc+ -j ACCEPT"));
		assert.ok(specs.includes("-o fc+ -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT"));
	});

	it("keeps machines away from the host's own services, except replies and ping", () => {
		const input = rules.filter((rule) => rule.chain === "YTIMESY-FC-IN").map((rule) => rule.spec.join(" "));
		assert.deepEqual(input, [
			"-i fc+ -m conntrack --ctstate RELATED,ESTABLISHED -j ACCEPT",
			"-i fc+ -p icmp --icmp-type echo-request -j ACCEPT",
			"-i fc+ -j DROP",
		]);
	});

	it("masquerades machine traffic that leaves the private range", () => {
		const nat = rules.find((rule) => rule.table === "nat");
		assert.deepEqual(nat, { table: "nat", chain: "POSTROUTING", spec: ["-s", NET.supernet, "!", "-d", NET.supernet, "-j", "MASQUERADE"], own: false });
	});
});

describe("ensureHostNetwork", () => {
	const recorder = (failures = {}) => {
		const calls = [];
		const run = async (command, args) => {
			calls.push([command, ...args].join(" "));
			const key = [command, ...args].join(" ");
			for (const [pattern, result] of Object.entries(failures)) if (key.includes(pattern)) return result;
			return { stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), exitCode: 0 };
		};
		return { run, calls };
	};

	it("turns on forwarding, builds the chains, then jumps into them last", async () => {
		const { run, calls } = recorder();
		await ensureHostNetwork(run, { blockedCidrs: [] });
		assert.equal(calls[0], "sysctl -w net.ipv4.ip_forward=1");
		const flushForward = calls.findIndex((call) => call.includes("-F YTIMESY-FC"));
		const firstJump = calls.findIndex((call) => call.includes("-j YTIMESY-FC"));
		const lastAppend = calls.map((call) => call.includes("-A YTIMESY-FC")).lastIndexOf(true);
		assert.ok(flushForward > 0 && firstJump > lastAppend, "rules are in place before the jump");
	});

	it("does not add a jump or masquerade rule that is already there", async () => {
		const { run, calls } = recorder();
		await ensureHostNetwork(run, { blockedCidrs: [] });
		const checks = calls.filter((call) => call.includes(" -C "));
		assert.ok(checks.length >= 3, "each one-off rule is checked first");
		const appended = calls.filter((call) => /-t nat -A POSTROUTING/.test(call));
		assert.equal(appended.length, 0, "an existing masquerade rule is left alone (checks passed)");
	});

	it("adds the rules whose check fails", async () => {
		const { run, calls } = recorder({ "-t nat -C POSTROUTING": { stdout: Buffer.alloc(0), stderr: Buffer.from("no match"), exitCode: 1 } });
		await ensureHostNetwork(run, { blockedCidrs: [] });
		assert.ok(calls.some((call) => /-t nat -A POSTROUTING/.test(call)));
	});

	it("fails with a 503 naming the step when a command cannot run", async () => {
		const { run } = recorder({ "ip_forward": { stdout: Buffer.alloc(0), stderr: Buffer.from("denied"), exitCode: 1 } });
		await assert.rejects(ensureHostNetwork(run, {}), (error) => error.status === 503 && /host network/.test(error.message));
	});
});
