/**
 * The AWS turn runner box fleet (us-east-1), as code: the instance role the
 * edge's enrollment check expects, its instance profile, a security group
 * with no inbound rules, the box log group, the launch template that runs
 * infra/turn-box/bootstrap.sh, the Auto Scaling group, CPU target tracking
 * and alarms. Replaces infra/turn-box/fleet.py and the hand-made IAM role.
 *
 * Run only through scripts/infra.ts (it plans first and refuses deletions
 * and replacements of the protected resources below):
 *
 *   node --import tsx scripts/infra.ts plan aws --stage production
 *
 * Production only: there is no development fleet (development turns run in
 * their Durable Objects).
 *
 * Beside it, behind FLEET_WORKSPACE_HOSTS (off by default, not deployed):
 * the workspace host fleet, its own role, profile, security group, log
 * group, spot launch template and Auto Scaling group (Host*).
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import * as ec2 from "@distilled.cloud/aws/ec2";
import * as Alchemy from "alchemy";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import { stackState } from "./src/state.ts";
import { turnBoxUserData } from "./src/turn-box-user-data.ts";
import { workspaceHostUserData } from "./src/workspace-host-user-data.ts";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repository, path), "utf8");

/** The names the edge, the boxes and the existing fleet already use. */
export const FLEET = {
	role: "ytimesy-box",
	group: "ytimesy-turn-box",
	// The template fleet.py made carries no Alchemy ownership tags, and
	// LaunchTemplate refuses an untagged one even with --adopt, so Alchemy
	// owns a new template and the adopted group switches to it. Running
	// boxes keep running; new boxes launch from this one.
	template: "ytimesy-turn-box-alchemy",
	logGroup: "/ytimesy/box",
	edgeUrl: "https://edge.ytimesy.com",
	instanceType: "t3.small",
	minSize: 2,
	maxSize: 6,
} as const;

const tags = { ytimesy: "turn-box" };

/**
 * Stack setting: the workspace host fleet exists only when this is true
 * (YTIMESY_FLEET_WORKSPACE_HOSTS=true for the plan or deploy). Off, the plan
 * is exactly the turn box fleet's.
 */
export const FLEET_WORKSPACE_HOSTS = process.env.YTIMESY_FLEET_WORKSPACE_HOSTS === "true";

/** The workspace host fleet: new names, nothing shared with the turn boxes. */
export const WORKSPACE_HOSTS = {
	// Its own role: a workspace host must never carry the turn box identity
	// (ytimesy-box) the edge's box enrollment accepts.
	role: "ytimesy-workspace-host",
	group: "ytimesy-workspace-host",
	template: "ytimesy-workspace-host",
	logGroup: "/ytimesy/workspace-host",
	// x86, the cheapest 16 vCPU / 64 GiB spot type in us-east-1 when chosen.
	instanceType: "m6i.4xlarge",
	rootGiB: 200,
	minSize: 0,
	maxSize: 10,
} as const;

const hostTags = { ytimesy: "workspace-host" };

/** A public value the host user data needs; required only when enabled. */
const hostSetting = (name: string) => {
	const value = process.env[name];
	if (!value)
		throw new Error(`${name} must be set when YTIMESY_FLEET_WORKSPACE_HOSTS=true.`);
	return value;
};

/**
 * The default VPC's default-for-AZ subnets, as fleet.py used: read at plan
 * time, so no account identifier is kept in the repository.
 */
const defaultSubnetIds = Effect.gen(function* () {
	const { Vpcs } = yield* ec2.describeVpcs({ Filters: [{ Name: "isDefault", Values: ["true"] }] });
	const vpcId = Vpcs?.[0]?.VpcId;
	if (!vpcId) return yield* Effect.die(new Error("The region has no default VPC."));
	const { Subnets } = yield* ec2.describeSubnets({
		Filters: [
			{ Name: "vpc-id", Values: [vpcId] },
			{ Name: "default-for-az", Values: ["true"] },
		],
	});
	const ids = (Subnets ?? [])
		.map((subnet) => subnet.SubnetId)
		.filter((id): id is `subnet-${string}` => id?.startsWith("subnet-") ?? false)
		.sort();
	if (ids.length === 0) return yield* Effect.die(new Error("The default VPC has no default subnets."));
	return ids;
}).pipe(Effect.orDie);

export default Alchemy.Stack(
	"ytimesy-aws",
	{ providers: AWS.providers(), state: stackState() },
	Effect.gen(function* () {
		const role = yield* AWS.IAM.Role("BoxRole", {
			roleName: FLEET.role,
			description: "Turn runner box: CloudWatch logs only (enrollment signs STS GetCallerIdentity, which needs no permission)",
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
			tags,
		}).pipe(RemovalPolicy.protect());

		const profile = yield* AWS.IAM.InstanceProfile("BoxProfile", {
			instanceProfileName: FLEET.role,
			roleName: role.roleName,
			tags,
		}).pipe(RemovalPolicy.protect());

		const vpc = AWS.EC2.Vpc.lookup({ isDefault: true });
		const group = yield* AWS.EC2.SecurityGroup("BoxSecurityGroup", {
			vpcId: vpc.vpcId,
			groupName: FLEET.group,
			description: "Turn runner box: no inbound rules",
			ingress: [],
			// egress omitted: the default allow-all outbound rule (the box
			// calls the edge, R2, nodejs.org and CloudWatch).
			tags,
		}).pipe(RemovalPolicy.protect());

		yield* AWS.Logs.LogGroup("BoxLogs", {
			logGroupName: FLEET.logGroup,
			retention: "14 days",
			tags,
		}).pipe(RemovalPolicy.retain());

		const template = yield* AWS.AutoScaling.LaunchTemplate("BoxTemplate", {
			launchTemplateName: FLEET.template,
			imageId: AWS.EC2.ubuntu2404(),
			instanceType: FLEET.instanceType,
			securityGroupIds: [group.groupId],
			instanceProfileName: profile.instanceProfileName,
			userData: turnBoxUserData({
				bootstrap: read("infra/turn-box/bootstrap.sh"),
				sigv4: read("infra/turn-box/sigv4.mjs"),
				start: read("infra/turn-box/start.mjs"),
				edgeUrl: FLEET.edgeUrl,
				logGroup: FLEET.logGroup,
			}),
			metadataOptions: { httpTokens: "required", httpEndpoint: "enabled", httpPutResponseHopLimit: 1 },
			// patches/@alchemy.run__aws: passed through to EC2 as-is.
			blockDeviceMappings: [
				{ DeviceName: "/dev/sda1", Ebs: { VolumeSize: 20, VolumeType: "gp3", DeleteOnTermination: true } },
			],
			tags: { ...tags, Name: FLEET.group },
		}).pipe(RemovalPolicy.retain());

		const subnetIds = yield* defaultSubnetIds;

		const fleet = yield* AWS.AutoScaling.AutoScalingGroup("BoxFleet", {
			autoScalingGroupName: FLEET.group,
			launchTemplate: template,
			subnetIds,
			minSize: FLEET.minSize,
			maxSize: FLEET.maxSize,
			healthCheckType: "EC2",
			healthCheckGracePeriod: "5 minutes",
			tags,
		}).pipe(RemovalPolicy.protect());

		// Grow under load instead of staying at the minimum.
		yield* AWS.AutoScaling.ScalingPolicy("BoxCpu", {
			policyName: "ytimesy-turn-box-cpu",
			autoScalingGroup: fleet,
			predefinedMetricType: "ASGAverageCPUUtilization",
			targetValue: 60,
			estimatedInstanceWarmup: "3 minutes",
		});

		// A box that fails its EC2 status checks (the group replaces it, but a
		// repeating failure means the launch template or the image is broken).
		yield* AWS.CloudWatch.Alarm("BoxStatusCheck", {
			name: "ytimesy-turn-box-status-check",
			AlarmDescription: "A turn box failed its EC2 status check for 5 minutes",
			Namespace: "AWS/EC2",
			MetricName: "StatusCheckFailed",
			Dimensions: [{ Name: "AutoScalingGroupName", Value: fleet.autoScalingGroupName }],
			Statistic: "Maximum",
			Period: 60,
			EvaluationPeriods: 5,
			Threshold: 1,
			ComparisonOperator: "GreaterThanOrEqualToThreshold",
			TreatMissingData: "notBreaching",
			tags,
		});

		// The whole fleet pinned on CPU: scaling is at its maximum or a turn loops.
		yield* AWS.CloudWatch.Alarm("BoxCpuHigh", {
			name: "ytimesy-turn-box-cpu-high",
			AlarmDescription: "Turn box fleet CPU above 85% for 15 minutes",
			Namespace: "AWS/EC2",
			MetricName: "CPUUtilization",
			Dimensions: [{ Name: "AutoScalingGroupName", Value: fleet.autoScalingGroupName }],
			Statistic: "Average",
			Period: 300,
			EvaluationPeriods: 3,
			Threshold: 85,
			ComparisonOperator: "GreaterThanThreshold",
			TreatMissingData: "notBreaching",
			tags,
		});

		const hosts = FLEET_WORKSPACE_HOSTS ? yield* workspaceHostFleet(subnetIds) : undefined;

		return {
			group: fleet.autoScalingGroupName,
			template: template.launchTemplateName,
			role: role.roleArn,
			...(hosts ? { hosts } : {}),
		};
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
				bundleUrl: hostSetting("YTIMESY_WORKSPACE_HOST_BUNDLE_URL"),
				publicKey: hostSetting("YTIMESY_WORKSPACE_HOST_PUBLIC_KEY"),
			}),
			metadataOptions: { httpTokens: "required", httpEndpoint: "enabled", httpPutResponseHopLimit: 1 },
			// patches/@alchemy.run__aws: both passed through to EC2 as-is.
			blockDeviceMappings: [
				{
					DeviceName: "/dev/sda1",
					Ebs: { VolumeSize: WORKSPACE_HOSTS.rootGiB, VolumeType: "gp3", DeleteOnTermination: true },
				},
			],
			instanceMarketOptions: {
				MarketType: "spot",
				SpotOptions: { SpotInstanceType: "one-time", InstanceInterruptionBehavior: "terminate" },
			},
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

		return {
			group: fleet.autoScalingGroupName,
			template: template.launchTemplateName,
			role: role.roleArn,
		};
	});
}