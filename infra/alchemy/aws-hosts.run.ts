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
 * Needs YTIMESY_WORKSPACE_HOST_BUNDLE_URL (https) and
 * YTIMESY_WORKSPACE_HOST_PUBLIC_KEY (the edge's Ed25519 public key); neither
 * is a secret.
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
import { workspaceHostUserData } from "./src/workspace-host-user-data.ts";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repository, path), "utf8");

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