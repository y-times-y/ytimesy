// Networking for Firecracker workspaces. Each machine gets a tap device and a /30 out of one private /16
// (host on .1, guest on .2). The firewall is host-wide, written once against the `fc+` interface name:
//   - machine to machine traffic is dropped;
//   - the link-local range (the instance metadata service, the VPC resolver) and any configured range
//     (WORKSPACE_HOST_BLOCK_CIDRS) is unreachable from a machine;
//   - everything else may leave (full network by default), masqueraded;
//   - a machine may not open connections to the host's own services (replies and ping are allowed).
import { WorkspaceError } from "./workspace-common.mjs";

export const NET = Object.freeze({
	/** Every machine's /30 lives here. */
	supernet: "10.200.0.0/16",
	/** 16 384 /30 networks in a /16. */
	maxSlots: 16_384,
	interfacePrefix: "fc",
});

const FORWARD_CHAIN = "YTIMESY-FC";
const INPUT_CHAIN = "YTIMESY-FC-IN";

/** Addresses of slot `slot`: a tap name (at most 15 characters), host and guest IPv4, the mask length and a unique MAC. */
export function slotAddresses(slot) {
	if (!Number.isInteger(slot) || slot < 0 || slot >= NET.maxSlots) throw new RangeError(`slot must be an integer in [0, ${NET.maxSlots - 1}]`);
	const third = slot >> 6;
	const base = (slot & 63) * 4;
	const hex = (value) => value.toString(16).padStart(2, "0");
	return {
		tap: `${NET.interfacePrefix}${slot}`,
		host: `10.200.${third}.${base + 1}`,
		guest: `10.200.${third}.${base + 2}`,
		mask: 30,
		// Locally administered, unicast; the last two bytes are the slot.
		mac: `06:00:0a:c8:${hex(slot >> 8)}:${hex(slot & 255)}`,
	};
}

/** `ip` commands that make slot's tap: [command, args, options?]. `tolerate` is an error text that still counts as done. */
export function tapSetupCommands(slot, { uid, gid } = {}) {
	const { tap, host, mask } = slotAddresses(slot);
	const owner = uid === undefined ? [] : ["user", String(uid), ...(gid === undefined ? [] : ["group", String(gid)])];
	return [
		["ip", ["tuntap", "add", "dev", tap, "mode", "tap", ...owner], { tolerate: /File exists|Device or resource busy/i }],
		["ip", ["addr", "replace", `${host}/${mask}`, "dev", tap]],
		["ip", ["link", "set", tap, "up"]],
	];
}

export function tapTeardownCommands(slot) {
	return [["ip", ["link", "del", slotAddresses(slot).tap], { tolerate: /Cannot find device|does not exist/i }]];
}

const forward = (...spec) => ({ table: "filter", chain: FORWARD_CHAIN, spec, own: true });
const input = (...spec) => ({ table: "filter", chain: INPUT_CHAIN, spec, own: true });

/** The host-wide rules, in the order they must appear. `own` rules live in a chain this module flushes and rebuilds. */
export function hostRules({ blockedCidrs = [] } = {}) {
	const prefix = `${NET.interfacePrefix}+`;
	return [
		forward("-i", prefix, "-o", prefix, "-j", "DROP"),
		forward("-i", prefix, "-d", "169.254.0.0/16", "-j", "DROP"),
		...blockedCidrs.map((cidr) => forward("-i", prefix, "-d", cidr, "-j", "DROP")),
		forward("-i", prefix, "-j", "ACCEPT"),
		forward("-o", prefix, "-m", "conntrack", "--ctstate", "RELATED,ESTABLISHED", "-j", "ACCEPT"),
		input("-i", prefix, "-m", "conntrack", "--ctstate", "RELATED,ESTABLISHED", "-j", "ACCEPT"),
		input("-i", prefix, "-p", "icmp", "--icmp-type", "echo-request", "-j", "ACCEPT"),
		input("-i", prefix, "-j", "DROP"),
		{ table: "nat", chain: "POSTROUTING", spec: ["-s", NET.supernet, "!", "-d", NET.supernet, "-j", "MASQUERADE"], own: false },
	];
}

/**
 * Makes the host able to carry machine traffic and puts the firewall in place. Idempotent: safe at every
 * agent start and before every boot. `run(command, args)` answers {stdout, stderr, exitCode}.
 */
export async function ensureHostNetwork(run, { blockedCidrs = [] } = {}) {
	const must = async (step, command, args, tolerate) => {
		const result = await run(command, args, { timeoutMs: 30_000 });
		if (result.exitCode === 0) return result;
		if (tolerate?.test(result.stderr.toString())) return result;
		throw new WorkspaceError(503, `host network setup (${step}) failed: ${result.stderr.toString().trim().slice(-500) || `exit ${result.exitCode}`}`);
	};
	const iptables = (step, args, tolerate) => must(step, "iptables", ["-w", ...args], tolerate);

	await must("ip_forward", "sysctl", ["-w", "net.ipv4.ip_forward=1"]);
	const rules = hostRules({ blockedCidrs });
	for (const chain of [FORWARD_CHAIN, INPUT_CHAIN]) {
		await iptables(`create ${chain}`, ["-N", chain], /Chain already exists/i);
		await iptables(`flush ${chain}`, ["-F", chain]);
	}
	for (const rule of rules) {
		if (rule.own) await iptables(`rule ${rule.chain}`, ["-A", rule.chain, ...rule.spec]);
		else {
			const table = ["-t", rule.table];
			const present = await run("iptables", ["-w", ...table, "-C", rule.chain, ...rule.spec], { timeoutMs: 30_000 });
			if (present.exitCode !== 0) await iptables(`rule ${rule.chain}`, [...table, "-A", rule.chain, ...rule.spec]);
		}
	}
	// The jumps go in last, so a half-built chain is never in the path.
	for (const [from, chain] of [["FORWARD", FORWARD_CHAIN], ["INPUT", INPUT_CHAIN]]) {
		const present = await run("iptables", ["-w", "-C", from, "-j", chain], { timeoutMs: 30_000 });
		if (present.exitCode !== 0) await iptables(`jump ${from}`, ["-I", from, "1", "-j", chain]);
	}
}
