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

test("bare metal (no nested virtualization), the system disk plus a separate provisioned data volume", () => {
	// Nested virtualization lost Firecracker VMs under load (2026-12-06: 15 to 70 exits in 4 minutes, kvm_intel invalid VMCS);
	// bare metal had none. So the template asks for a .metal instance and carries nothing nested-specific.
	assert.equal("cpuOptions" in template, false);
	assert.match(FC.instanceType, /^[a-z0-9]+\.metal(-[0-9a-z]+)?$/);
	assert.equal(FC.instanceType, "m7i.metal-24xl");
	assert.deepEqual(template.blockDeviceMappings.map((disk) => [disk.DeviceName, disk.Ebs.VolumeSize]), [["/dev/sda1", FC.rootGiB], [FC.dataDevice, FC.dataGiB]]);
	const data = template.blockDeviceMappings[1]?.Ebs as { Iops?: number; Throughput?: number; VolumeType: string };
	assert.equal(data.VolumeType, "gp3");
	assert.equal(data.Iops, FC.dataIops);
	assert.equal(data.Throughput, FC.dataThroughputMiBps);
	assert.equal(template.metadataOptions.httpTokens, "required");
	assert.equal(template.metadataOptions.httpPutResponseHopLimit, 1);
	assert.deepEqual(template.securityGroupIds, ["sg-1"]);
	assert.ok(Buffer.byteLength(template.userData) < 16_000);
});

test("the data volume holds a full host: about 390 workspaces at the disk admission assumes (3 GiB) plus the images", () => {
	const usableMiB = FC.dataGiB * 1024 - 10_240 /* free-disk floor */ - 12 * 1024 /* base image, kernel, templates */;
	assert.ok(usableMiB / 3072 >= 390, `${Math.floor(usableMiB / 3072)} workspaces fit`);
});

test("the hourly cost covers the instance, both disks and the provisioned IOPS and throughput", () => {
	const gp3 = 0.08 / 730;
	const disks = (FC.rootGiB + FC.dataGiB) * gp3;
	const provisioned = ((FC.dataIops - 3000) * 0.005 + (FC.dataThroughputMiBps - 125) * 0.04) / 730;
	assert.ok(Math.abs(FC.hourlyUsd - (4.8384 + disks + provisioned)) < 0.01, String(FC.hourlyUsd));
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

test("the Firecracker group is two big hosts at most, and the groups together never outgrow the tunnel slots they share", async () => {
	const { workspaceHostTunnelSlots } = await import("./workspace-host-tunnels.ts");
	const slots = workspaceHostTunnelSlots("production").length;
	// A metal host carries ~390 workspaces ($5 an hour): one serves the 100-user peak, a second is headroom.
	assert.equal(FC.maxSize, 2);
	assert.ok(FC.maxSize <= slots && WORKSPACE_HOSTS.maxSize <= slots);
	// Both groups draw from the same slots (the DB hands each enrolling host a free one), so hosts beyond the slots
	// cannot serve; the origin only ever wakes one group (YTIMESY_EC2_HOST_GROUP) and a host's own scaler grows its own.
	assert.equal(slots, 8);
});
