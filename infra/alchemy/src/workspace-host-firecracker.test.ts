import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { firecrackerHostsEnabled, firecrackerLaunchTemplate, firecrackerRoleStatements, groupsAreDistinct } from "./workspace-host-firecracker.ts";
import { WORKSPACE_HOSTS, WORKSPACE_HOSTS_FIRECRACKER as FC } from "./workspace-host-fleet.ts";

const read = (path: string) => readFileSync(join(import.meta.dirname, "..", "..", path), "utf8");
const userData = { template: read("workspace-host/user-data.sh"), sigv4: read("turn-box/sigv4.mjs"), enroll: read("workspace-host/enroll.mjs"), edgeUrl: "https://edge.example.test" };
const template = firecrackerLaunchTemplate({ userData, securityGroupId: "sg-1", instanceProfileName: "ytimesy-workspace-host", tags: { ytimesy: "workspace-host" } });

test("the Firecracker group is opt-in: off unless the flag is exactly 1", () => {
	assert.equal(firecrackerHostsEnabled({}), false);
	assert.equal(firecrackerHostsEnabled({ YTIMESY_WORKSPACE_HOSTS_FIRECRACKER: "0" }), false);
	assert.equal(firecrackerHostsEnabled({ YTIMESY_WORKSPACE_HOSTS_FIRECRACKER: "true" }), false);
	assert.equal(firecrackerHostsEnabled({ YTIMESY_WORKSPACE_HOSTS_FIRECRACKER: "1" }), true);
});

test("it is its own group and template, created at 0 hosts, and its host scaler is pointed at it", () => {
	assert.ok(groupsAreDistinct());
	assert.equal(FC.minSize, 0);
	assert.ok(template.userData.includes("WORKSPACE_HOST_RUNTIME='firecracker'"));
	assert.ok(template.userData.includes(`WORKSPACE_HOST_ASG=${FC.group}`));
});

test("nested virtualization on an 8th-generation Intel instance, the system disk plus a separate data volume", () => {
	assert.deepEqual(template.cpuOptions, { NestedVirtualization: "enabled" });
	assert.match(FC.instanceType, /^(m8i|c8i|r8i)\./);
	assert.deepEqual(template.blockDeviceMappings.map((disk) => [disk.DeviceName, disk.Ebs.VolumeSize]), [["/dev/sda1", FC.rootGiB], [FC.dataDevice, FC.dataGiB]]);
	assert.equal(template.metadataOptions.httpTokens, "required");
	assert.equal(template.metadataOptions.httpPutResponseHopLimit, 1);
	assert.deepEqual(template.securityGroupIds, ["sg-1"]);
	assert.ok(Buffer.byteLength(template.userData) < 16_000);
});

test("the hourly cost covers the instance and both disks, and stays near what a Docker host costs", () => {
	const disks = ((FC.rootGiB + FC.dataGiB) * 0.08) / 730;
	assert.ok(Math.abs(FC.hourlyUsd - (0.556 + disks)) < 0.01, String(FC.hourlyUsd));
	assert.ok(FC.hourlyUsd / WORKSPACE_HOSTS.hourlyUsd < 1.15);
});

test("the extra role statements read one artifact prefix and scale only the Firecracker group", () => {
	const [read3, scaling] = firecrackerRoleStatements();
	assert.deepEqual(read3.Action, ["s3:GetObject"]);
	assert.deepEqual(read3.Resource, ["arn:aws:s3:::ytimesy-origin-releases/workspace-host-fc/*"]);
	assert.ok(String(scaling.Resource).endsWith(`autoScalingGroupName/${FC.group}`));
	assert.notEqual(scaling.Resource, `arn:aws:autoscaling:*:*:autoScalingGroup:*:autoScalingGroupName/${WORKSPACE_HOSTS.group}`);
});

test("the guest artifact location matches what the host scripts read (image/spec.mjs)", async () => {
	const { ARTIFACTS } = await import("../../workspace-host/image/spec.mjs");
	assert.equal(ARTIFACTS.bucket, FC.artifactBucket);
	assert.equal(ARTIFACTS.prefix, FC.artifactPrefix);
});

test("a Firecracker host's service reads the settings host-setup writes (guest DNS, paths), and a Docker host's does not", () => {
	assert.ok(template.userData.includes("EnvironmentFile=-/etc/workspace-host/firecracker.env"));
	const docker = userData.template.replace("__WORKSPACE_HOST_RUNTIME__", "docker");
	// The line sits in the Firecracker-only drop-in (written when the runtime is not docker), not in the base unit.
	const baseUnit = docker.slice(docker.indexOf("cat > /etc/systemd/system/workspace-host.service <<UNIT"), docker.indexOf("# Firecracker: no Docker."));
	assert.ok(!baseUnit.includes("firecracker.env"));
});

test("the Firecracker group may grow to the whole fleet, and no group can outgrow the tunnel slots they share", async () => {
	const { workspaceHostTunnelSlots } = await import("./workspace-host-tunnels.ts");
	const slots = workspaceHostTunnelSlots("production").length;
	assert.equal(FC.maxSize, WORKSPACE_HOSTS.maxSize);
	assert.ok(FC.maxSize <= slots && WORKSPACE_HOSTS.maxSize <= slots);
	// Both groups draw from the same slots (the DB hands each enrolling host a free one), so hosts beyond the slots
	// cannot serve; the origin only ever wakes one group (YTIMESY_EC2_HOST_GROUP) and a host's own scaler grows its own.
	assert.equal(slots, 8);
});
