import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { SCALER, createScaler, parseGroup, scaleDecision, signAwsRequest } from "./scaler.mjs";

const asg = (over = {}) => ({ desired: 2, min: 0, max: 8, inService: 2, ...over });
const self = (over = {}) => ({ resident: 10, stopped: 5, freeSlots: 30, emptyForMs: 0, ...over });

describe("signing", () => {
	it("matches AWS's published SigV4 test vector (get-vanilla)", () => {
		const signed = signAwsRequest({
			method: "GET",
			host: "example.amazonaws.com",
			path: "/",
			query: "",
			headers: {},
			body: "",
			region: "us-east-1",
			service: "service",
			credentials: { accessKeyId: "AKIDEXAMPLE", secretAccessKey: "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY" },
			stamp: "20150830T123600Z",
		});
		assert.equal(
			signed.authorization,
			"AWS4-HMAC-SHA256 Credential=AKIDEXAMPLE/20150830/us-east-1/service/aws4_request, SignedHeaders=host;x-amz-date, Signature=5fa00fa31553b73ebf1942676e86291e8372ff2a2260956d9b8aae1d763fbf31",
		);
	});

	it("signs the session token header when credentials carry one", () => {
		const signed = signAwsRequest({
			method: "POST",
			host: "autoscaling.us-east-1.amazonaws.com",
			path: "/",
			query: "",
			headers: { "content-type": "application/x-www-form-urlencoded" },
			body: "Action=DescribeAutoScalingGroups&Version=2011-01-01",
			region: "us-east-1",
			service: "autoscaling",
			credentials: { accessKeyId: "AKID", secretAccessKey: "secret", token: "tok" },
			stamp: "20261202T120000Z",
		});
		assert.match(signed.authorization, /SignedHeaders=content-type;host;x-amz-date;x-amz-security-token,/);
		assert.equal(signed.headers["x-amz-security-token"], "tok");
	});
});

describe("the decision", () => {
	const fleet = (over = {}) => ({ hosts: 2, capacity: 140, freeSlots: 60, ...over });

	it("does nothing while the fleet has room", () => {
		assert.deepEqual(scaleDecision({ fleet: fleet(), self: self(), asg: asg() }), { action: "none" });
	});

	it("scales out one host when free slots drop below the floor", () => {
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 12 }), self: self(), asg: asg() }), { action: "out", desired: 3 });
	});

	it("scales out two when nearly full, but never past the maximum", () => {
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 3 }), self: self(), asg: asg() }), { action: "out", desired: 4 });
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 3 }), self: self(), asg: asg({ desired: 7, inService: 7 }) }), { action: "out", desired: 8 });
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 3 }), self: self(), asg: asg({ desired: 8, inService: 8 }) }), { action: "none" });
	});

	it("never asks for hosts while the group is being scaled in or is at zero (the origin retiring it)", () => {
		// The origin set desired 0 while this host is still shutting down: the fleet looks full, but nothing may ask for more.
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 0 }), self: self(), asg: asg({ desired: 0, inService: 1 }) }), { action: "none" });
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 0 }), self: self(), asg: asg({ desired: 1, inService: 3 }) }), { action: "none" });
	});

	it("waits while a host it asked for is still starting", () => {
		assert.deepEqual(scaleDecision({ fleet: fleet({ freeSlots: 3 }), self: self(), asg: asg({ desired: 3, inService: 2 }) }), { action: "none" });
	});

	it("scales out earlier on a bigger fleet (a fifth of its capacity)", () => {
		assert.deepEqual(scaleDecision({ fleet: fleet({ hosts: 6, capacity: 600, freeSlots: 100 }), self: self(), asg: asg({ desired: 6, inService: 6 }) }), { action: "out", desired: 7 });
	});

	it("retires only a host that has been completely empty for a while, with plenty of room left", () => {
		const ready = { fleet: fleet({ freeSlots: 120 }), self: self({ resident: 0, stopped: 0, freeSlots: 70, emptyForMs: SCALER.selfEmptyMs }), asg: asg() };
		assert.deepEqual(scaleDecision(ready), { action: "in" });
		assert.deepEqual(scaleDecision({ ...ready, self: self({ resident: 0, stopped: 1, freeSlots: 70, emptyForMs: SCALER.selfEmptyMs }) }), { action: "none" });
		assert.deepEqual(scaleDecision({ ...ready, self: self({ resident: 0, stopped: 0, freeSlots: 70, emptyForMs: 60_000 }) }), { action: "none" });
		assert.deepEqual(scaleDecision({ ...ready, fleet: fleet({ hosts: 1, freeSlots: 120 }) }), { action: "none" });
		assert.deepEqual(scaleDecision({ ...ready, fleet: fleet({ freeSlots: 80 }) }), { action: "none" }); // only 10 left without it
		assert.deepEqual(scaleDecision({ ...ready, asg: asg({ desired: 1, inService: 1 }) }), { action: "none" });
	});
});

describe("reading the group", () => {
	it("reads desired, min, max and the instances in service", () => {
		const xml = `<DescribeAutoScalingGroupsResponse><AutoScalingGroups><member><MinSize>0</MinSize><MaxSize>8</MaxSize><DesiredCapacity>3</DesiredCapacity><Instances><member><LifecycleState>InService</LifecycleState></member><member><LifecycleState>Pending</LifecycleState></member><member><LifecycleState>InService</LifecycleState></member></Instances></member></AutoScalingGroups></DescribeAutoScalingGroupsResponse>`;
		assert.deepEqual(parseGroup(xml), { desired: 3, min: 0, max: 8, inService: 2 });
		assert.equal(parseGroup("<nothing/>"), null);
	});
});

describe("the scaler", () => {
	function harness({ health, group = asg(), time = { now: 1_000_000 } }) {
		const calls = [];
		const aws = {
			describeGroup: async () => group,
			setDesired: async (n) => calls.push(["desired", n]),
			terminateSelf: async (id) => calls.push(["terminate", id]),
		};
		const scaler = createScaler({ workspaces: { health: async () => health }, aws, instanceId: "i-self", now: () => time.now, log: { info() {}, warn() {} } });
		return { scaler, calls, time };
	}

	it("asks for another host when the fleet is nearly full", async () => {
		const { scaler, calls } = harness({ health: { workspaces: 70, stopped: 3, freeSlots: 2 } });
		await scaler.onFleet({ hosts: 1, capacity: 72, freeSlots: 2 });
		assert.deepEqual(calls, [["desired", 4]]);
	});

	// 2026-12-24: a host restarting its agent reported no room for a few seconds and ordered a second bare-metal host.
	it("orders nothing while its own agent is only restarting, and still replaces a host that is being reclaimed", async () => {
		const full = { hosts: 1, capacity: 5, freeSlots: 0 };
		const restarting = harness({ health: { workspaces: 5, stopped: 0, freeSlots: 0, draining: true, restarting: true } });
		await restarting.scaler.onFleet(full);
		assert.deepEqual(restarting.calls, []);
		const reclaimed = harness({ health: { workspaces: 5, stopped: 0, freeSlots: 0, draining: true } });
		await reclaimed.scaler.onFleet(full);
		assert.deepEqual(reclaimed.calls, [["desired", 4]]);
	});

	it("retires itself once empty long enough, and not before", async () => {
		const { scaler, calls, time } = harness({ health: { workspaces: 0, stopped: 0, freeSlots: 70 } });
		const fleet = { hosts: 2, capacity: 140, freeSlots: 130 };
		await scaler.onFleet(fleet);
		assert.deepEqual(calls, []);
		time.now += SCALER.selfEmptyMs + 1000;
		await scaler.onFleet(fleet);
		assert.deepEqual(calls, [["terminate", "i-self"]]);
	});

	it("never acts without fleet totals, and survives AWS errors", async () => {
		const { scaler, calls } = harness({ health: { workspaces: 70, stopped: 3, freeSlots: 2 } });
		await scaler.onFleet(undefined);
		assert.deepEqual(calls, []);
		const failing = createScaler({
			workspaces: { health: async () => ({ workspaces: 1, stopped: 0, freeSlots: 1 }) },
			aws: { describeGroup: async () => { throw new Error("denied"); }, setDesired: async () => {}, terminateSelf: async () => {} },
			instanceId: "i-self",
			log: { info() {}, warn() {} },
		});
		await assert.doesNotReject(failing.onFleet({ hosts: 1, capacity: 2, freeSlots: 1 }));
	});
});
