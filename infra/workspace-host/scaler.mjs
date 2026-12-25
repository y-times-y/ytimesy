// Fleet auto scaling from the hosts themselves (2026-12-02). Each host hears the fleet's totals in its heartbeat
// answer; only a host knows whether it holds any workspace, running or stopped. So a host asks for another host
// when the fleet runs low on room, and a host that has been completely empty for a while, with plenty of room
// left elsewhere, retires itself. It uses its instance role (no stored secret); the role may touch this group only.
import { createHash, createHmac } from "node:crypto";

export const SCALER = {
	/** Scale out when the fleet's free slots are below this, or a fifth of its capacity, whichever is more. */
	outMinFree: 16,
	outFraction: 0.2,
	/** Below this, ask for two hosts. */
	outUrgentFree: 6,
	/** A host retires itself only if the rest of the fleet keeps at least this many free slots. */
	inMinFreeRemaining: 40,
	/** ...and it has held no workspace at all (running or stopped) for this long. */
	selfEmptyMs: 20 * 60_000,
	/** Never retire below this many hosts. */
	minHosts: 1,
};

const sha = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();

/** AWS Signature Version 4. `stamp` is YYYYMMDDTHHMMSSZ. Returns the headers to send, `authorization` among them. */
export function signAwsRequest({ method, host, path = "/", query = "", headers = {}, body = "", region, service, credentials, stamp }) {
	const day = stamp.slice(0, 8);
	const all = { ...headers, host, "x-amz-date": stamp };
	if (credentials.token) all["x-amz-security-token"] = credentials.token;
	const names = Object.keys(all).map((name) => name.toLowerCase()).sort();
	const lowered = Object.fromEntries(Object.entries(all).map(([name, value]) => [name.toLowerCase(), String(value).trim()]));
	const canonical = [method, path, query, names.map((name) => `${name}:${lowered[name]}\n`).join(""), names.join(";"), sha(body)].join("\n");
	const scope = `${day}/${region}/${service}/aws4_request`;
	const key = hmac(hmac(hmac(hmac(`AWS4${credentials.secretAccessKey}`, day), region), service), "aws4_request");
	const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha(canonical)].join("\n")).digest("hex");
	return {
		authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}`,
		headers: { ...all, authorization: `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names.join(";")}, Signature=${signature}` },
	};
}

/** Desired, min, max and the instances in service, from a DescribeAutoScalingGroups answer (null: no group). */
export function parseGroup(xml) {
	const number = (tag) => {
		const match = new RegExp(`<${tag}>(\\d+)</${tag}>`).exec(xml);
		return match ? Number(match[1]) : null;
	};
	const desired = number("DesiredCapacity");
	if (desired === null) return null;
	return { desired, min: number("MinSize") ?? 0, max: number("MaxSize") ?? desired, inService: (xml.match(/<LifecycleState>InService<\/LifecycleState>/g) ?? []).length };
}

/** What this host should do given the fleet, itself and the group: nothing, ask for hosts, or retire. */
export function scaleDecision({ fleet, self, asg, config = SCALER }) {
	const floor = Math.max(config.outMinFree, Math.ceil(config.outFraction * fleet.capacity));
	const starting = asg.desired > asg.inService;
	// A group at zero, or with fewer wanted than running, is being retired by the origin: a host that is
	// shutting down sees a fleet with no room and must not order replacements (it brought up 3 hosts once).
	const retiring = asg.desired === 0 || asg.desired < asg.inService;
	if (fleet.freeSlots < floor && !starting && !retiring && asg.desired < asg.max)
		return { action: "out", desired: Math.min(asg.max, asg.desired + (fleet.freeSlots < config.outUrgentFree ? 2 : 1)) };
	const empty = self.resident === 0 && self.stopped === 0 && self.emptyForMs >= config.selfEmptyMs;
	if (empty && fleet.hosts >= 2 && asg.desired > Math.max(asg.min, config.minHosts) && fleet.freeSlots - self.freeSlots >= config.inMinFreeRemaining)
		return { action: "in" };
	return { action: "none" };
}

const IMDS = "http://169.254.169.254/latest";

/** The instance role's credentials from IMDSv2 (refreshed a minute before they expire). */
export function instanceRoleCredentials({ fetcher = fetch, now = Date.now } = {}) {
	let cached = null;
	return async () => {
		if (cached && cached.expires - now() > 60_000) return cached.value;
		const token = await (await fetcher(`${IMDS}/api/token`, { method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" }, signal: AbortSignal.timeout(2_000) })).text();
		const headers = { "x-aws-ec2-metadata-token": token };
		const role = (await (await fetcher(`${IMDS}/meta-data/iam/security-credentials/`, { headers, signal: AbortSignal.timeout(2_000) })).text()).trim().split("\n")[0];
		const body = await (await fetcher(`${IMDS}/meta-data/iam/security-credentials/${role}`, { headers, signal: AbortSignal.timeout(2_000) })).json();
		cached = { value: { accessKeyId: body.AccessKeyId, secretAccessKey: body.SecretAccessKey, token: body.Token }, expires: Date.parse(body.Expiration) };
		return cached.value;
	};
}

/** The three Auto Scaling calls the scaler makes, signed with `credentials()`. */
export function autoscalingClient({ group, region = "us-east-1", credentials, fetcher = fetch, now = Date.now }) {
	const host = `autoscaling.${region}.amazonaws.com`;
	const call = async (params) => {
		const body = new URLSearchParams({ ...params, Version: "2011-01-01" }).toString();
		const stamp = new Date(now()).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
		const { headers } = signAwsRequest({
			method: "POST",
			host,
			headers: { "content-type": "application/x-www-form-urlencoded; charset=utf-8" },
			body,
			region,
			service: "autoscaling",
			credentials: await credentials(),
			stamp,
		});
		const response = await fetcher(`https://${host}/`, { method: "POST", headers, body, signal: AbortSignal.timeout(15_000) });
		const text = await response.text();
		if (!response.ok) throw new Error(`autoscaling ${params.Action} answered ${response.status}: ${text.slice(0, 200)}`);
		return text;
	};
	return {
		describeGroup: async () => parseGroup(await call({ Action: "DescribeAutoScalingGroups", "AutoScalingGroupNames.member.1": group })),
		setDesired: (desired) => call({ Action: "SetDesiredCapacity", AutoScalingGroupName: group, DesiredCapacity: String(desired), HonorCooldown: "false" }),
		terminateSelf: (instanceId) => call({ Action: "TerminateInstanceInAutoScalingGroup", InstanceId: instanceId, ShouldDecrementDesiredCapacity: "true" }),
	};
}

/** Called with the fleet totals of each heartbeat answer; never throws. */
export function createScaler({ workspaces, aws, instanceId, now = Date.now, log = console, config = SCALER }) {
	let emptySince = null;
	return {
		async onFleet(fleet) {
			if (!fleet || typeof fleet.hosts !== "number") return;
			try {
				const health = await workspaces.health();
				// Its missing room is its own agent restarting, not a full fleet.
				if (health.restarting) return;
				const empty = health.workspaces === 0 && (health.stopped ?? 0) === 0;
				if (empty) emptySince ??= now();
				else emptySince = null;
				const group = await aws.describeGroup();
				if (!group) return;
				const decision = scaleDecision({
					fleet,
					self: { resident: health.workspaces, stopped: health.stopped ?? 0, freeSlots: health.freeSlots, emptyForMs: emptySince === null ? 0 : now() - emptySince },
					asg: group,
					config,
				});
				if (decision.action === "out") {
					log.info(JSON.stringify({ level: "info", message: "Scaling the workspace fleet out", desired: decision.desired, fleet }));
					await aws.setDesired(decision.desired);
				} else if (decision.action === "in") {
					log.info(JSON.stringify({ level: "info", message: "Retiring this empty workspace host", fleet }));
					await aws.terminateSelf(instanceId);
				}
			} catch (error) {
				log.warn(JSON.stringify({ level: "warn", message: "Fleet scaling failed", error: String(error?.message ?? error) }));
			}
		},
	};
}
