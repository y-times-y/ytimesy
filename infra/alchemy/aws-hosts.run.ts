/**
 * The workspace host fleet (us-east-1), its own stack beside the turn box
 * one (aws.run.ts): its own role, instance profile, security group with no
 * inbound rules, log group, spot launch template and Auto Scaling group
 * (Host*), created at 0 hosts. Nothing here is shared with or adopted from
 * the turn boxes, so it plans and deploys on its own
 * (docs/workspace-capacity-design.md, docs/infrastructure-as-code.md).
 *
 * Run only through scripts/infra.ts:
 *
 *   node --import tsx scripts/infra.ts plan aws-hosts --stage production
 *
 * Needs YTIMESY_WORKSPACE_HOST_EDGE_URL (the edge's https origin, not a
 * secret): a host enrolls there for its tunnel, the edge's public key and
 * the agent (infra/workspace-host/enroll.mjs).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { defaultSubnetIds } from "./src/default-subnets.ts";
import { stackState } from "./src/state.ts";
import { firecrackerFleetPolicy, firecrackerHostsEnabled, firecrackerLaunchTemplate, firecrackerRoleStatements } from "./src/workspace-host-firecracker.ts";
import { WORKSPACE_HOSTS, WORKSPACE_HOSTS_FIRECRACKER } from "./src/workspace-host-fleet.ts";
import { workspaceHostUserData } from "./src/workspace-host-user-data.ts";

export { WORKSPACE_HOSTS, WORKSPACE_HOSTS_FIRECRACKER };

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repository, path), "utf8");

const hostTags = { ytimesy: "workspace-host" };

/** A public value the host user data needs; required only when enabled. */
const hostSetting = (name: string) => {
	const value = process.env[name];
	if (!value)
		throw new Error(`${name} must be set to plan or deploy the workspace host stack.`);
	return value;
};

export default Alchemy.Stack(
	"ytimesy-aws-hosts",
	{ providers: AWS.providers(), state: stackState() },
	Effect.gen(function* () {
		return yield* workspaceHostFleet(yield* defaultSubnetIds);
	}),
);

/**
 * The workspace host chain, a copy of the turn box one under new logical ids.
 * Spot through the plain launch template (one-time, terminate on
 * interruption): the Auto Scaling group has no InstancesDistribution here,
 * and AWS refuses spot market options inside a mixed instances policy, so no
 * instanceRequirements. No desiredCapacity: a scaler owns it (created at 0).
 */
function workspaceHostFleet(subnetIds: `subnet-${string}`[]) {
	return Effect.gen(function* () {
		const role = yield* AWS.IAM.Role("HostRole", {
			roleName: WORKSPACE_HOSTS.role,
			description: "Workspace host: CloudWatch logs only (enrollment signs STS GetCallerIdentity, which needs no permission)",
			assumeRolePolicyDocument: {
				Version: "2012-10-17",
				Statement: [
					{
						Effect: "Allow",
						Principal: { Service: "ec2.amazonaws.com" },
						Action: ["sts:AssumeRole"],
					},
				],
			},
			managedPolicyArns: ["arn:aws:iam::aws:policy/CloudWatchAgentServerPolicy"],
			// A host scales its own fleet (infra/workspace-host/scaler.mjs): ask for hosts when the fleet
			// runs low, retire itself when empty. This group only.
			inlinePolicies: {
				"host-fleet-scaling": {
					Version: "2012-10-17",
					Statement: [
						{ Effect: "Allow", Action: ["autoscaling:DescribeAutoScalingGroups"], Resource: "*" },
						{
							Effect: "Allow",
							Action: ["autoscaling:SetDesiredCapacity", "autoscaling:TerminateInstanceInAutoScalingGroup"],
							Resource: `arn:aws:autoscaling:*:*:autoScalingGroup:*:autoScalingGroupName/${WORKSPACE_HOSTS.group}`,
						},
						// The opt-in Firecracker group (YTIMESY_WORKSPACE_HOSTS_FIRECRACKER=1): its artifacts and its own group.
						...(firecrackerHostsEnabled() ? firecrackerRoleStatements() : []),
					],
				},
			},
			tags: hostTags,
		}).pipe(RemovalPolicy.protect());

		const profile = yield* AWS.IAM.InstanceProfile("HostProfile", {
			instanceProfileName: WORKSPACE_HOSTS.role,
			roleName: role.roleName,
			tags: hostTags,
		}).pipe(RemovalPolicy.protect());

		const vpc = AWS.EC2.Vpc.lookup({ isDefault: true });
		const group = yield* AWS.EC2.SecurityGroup("HostSecurityGroup", {
			vpcId: vpc.vpcId,
			groupName: WORKSPACE_HOSTS.group,
			description: "Workspace host: no inbound rules (reached through an outbound Cloudflare Tunnel)",
			ingress: [],
			// egress omitted: the default allow-all outbound rule (edge, tunnel,
			// bundle download, package registries, CloudWatch).
			tags: hostTags,
		}).pipe(RemovalPolicy.protect());

		yield* AWS.Logs.LogGroup("HostLogGroup", {
			logGroupName: WORKSPACE_HOSTS.logGroup,
			retention: "14 days",
			tags: hostTags,
		}).pipe(RemovalPolicy.retain());

		const template = yield* AWS.AutoScaling.LaunchTemplate("HostTemplate", {
			launchTemplateName: WORKSPACE_HOSTS.template,
			imageId: AWS.EC2.ubuntu2404(),
			instanceType: WORKSPACE_HOSTS.instanceType,
			securityGroupIds: [group.groupId],
			instanceProfileName: profile.instanceProfileName,
			userData: workspaceHostUserData({
				template: read("infra/workspace-host/user-data.sh"),
				sigv4: read("infra/turn-box/sigv4.mjs"),
				enroll: read("infra/workspace-host/enroll.mjs"),
				edgeUrl: hostSetting("YTIMESY_WORKSPACE_HOST_EDGE_URL"),
			}),
			metadataOptions: { httpTokens: "required", httpEndpoint: "enabled", httpPutResponseHopLimit: 1 },
			// patches/@alchemy.run__aws: both passed through to EC2 as-is.
			blockDeviceMappings: [
				{
					DeviceName: "/dev/sda1",
					Ebs: { VolumeSize: WORKSPACE_HOSTS.rootGiB, VolumeType: "gp3", DeleteOnTermination: true },
				},
			],
			...(WORKSPACE_HOSTS.market === "spot"
				? {
						instanceMarketOptions: {
							MarketType: "spot",
							SpotOptions: { SpotInstanceType: "one-time", InstanceInterruptionBehavior: "terminate" },
						},
					}
				: {}),
			tags: { ...hostTags, Name: WORKSPACE_HOSTS.group },
		}).pipe(RemovalPolicy.retain());

		const fleet = yield* AWS.AutoScaling.AutoScalingGroup("HostFleet", {
			autoScalingGroupName: WORKSPACE_HOSTS.group,
			launchTemplate: template,
			subnetIds,
			minSize: WORKSPACE_HOSTS.minSize,
			maxSize: WORKSPACE_HOSTS.maxSize,
			healthCheckType: "EC2",
			healthCheckGracePeriod: "5 minutes",
			tags: hostTags,
		}).pipe(RemovalPolicy.protect());

		// The opt-in Firecracker group: nothing is created unless the flag is on, and it starts at 0 hosts.
		const firecracker = firecrackerHostsEnabled()
			? yield* Effect.gen(function* () {
					const fcTemplate = yield* AWS.AutoScaling.LaunchTemplate("HostTemplateFirecracker", {
						imageId: AWS.EC2.ubuntu2404(),
						...firecrackerLaunchTemplate({
							userData: {
								template: read("infra/workspace-host/user-data.sh"),
								sigv4: read("infra/turn-box/sigv4.mjs"),
								enroll: read("infra/workspace-host/enroll.mjs"),
								edgeUrl: hostSetting("YTIMESY_WORKSPACE_HOST_EDGE_URL"),
							},
							securityGroupId: group.groupId,
							instanceProfileName: profile.instanceProfileName,
							tags: hostTags,
						}),
					}).pipe(RemovalPolicy.retain());
					const fcFleet = yield* AWS.AutoScaling.AutoScalingGroup("HostFleetFirecracker", {
						autoScalingGroupName: WORKSPACE_HOSTS_FIRECRACKER.group,
						launchTemplate: fcTemplate,
						subnetIds,
						minSize: WORKSPACE_HOSTS_FIRECRACKER.minSize,
						maxSize: WORKSPACE_HOSTS_FIRECRACKER.maxSize,
						healthCheckType: "EC2",
						healthCheckGracePeriod: "5 minutes",
						// Spot bare metal over several types, with capacity rebalancing (see firecrackerFleetPolicy).
						...firecrackerFleetPolicy(),
						tags: hostTags,
					}).pipe(RemovalPolicy.protect());
					// Without this hold the group begins terminating a reclaimed host the moment the
					// notice arrives (measured: about 30 s), cutting the host's own drain window short.
					// 120 s matches the two-minute spot warning; the host's stop timeout is 110 s.
					yield* AWS.AutoScaling.LifecycleHook("HostFleetFirecrackerTerminating", {
						autoScalingGroup: fcFleet,
						lifecycleTransition: "TERMINATING",
						heartbeatTimeout: "120 seconds",
						defaultResult: "CONTINUE",
					});
					return { group: fcFleet.autoScalingGroupName, template: fcTemplate.launchTemplateName };
				})
			: null;

		return {
			group: fleet.autoScalingGroupName,
			template: template.launchTemplateName,
			role: role.roleArn,
			firecracker,
		};
	});
}