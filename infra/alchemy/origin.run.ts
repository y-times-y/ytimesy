/**
 * The AWS origin (us-east-1), as code, in its own stack beside the turn box
 * (aws.run.ts) and workspace host (aws-hosts.run.ts) ones, so it plans and
 * deploys without adopting anything. Everything here is new and nothing
 * touches an existing resource:
 *
 * - one ARM instance (ORIGIN.instanceType) in an Auto Scaling group of 1 to
 *   2, in the default VPC's public subnets, with NO inbound rules, no load
 *   balancer and no NAT gateway;
 * - a Cloudflare Tunnel named ytimesy-origin-production and a proxied DNS
 *   record for origin.ytimesy.com only. The existing ytimesy.com and
 *   edge.ytimesy.com records are not touched: pointing the app host and the
 *   boxes at the origin is a separate, reversible cutover
 *   (docs/aws-origin-runbook.md);
 * - the connector token as the SecureString /ytimesy/origin/tunnel-token
 *   (standard tier, $0). Every other parameter under /ytimesy/origin is
 *   written by scripts/publish-origin.ts, which this stack only grants read
 *   access to by name;
 * - the release bucket the instance reads the tarball from, the role and
 *   instance profile, the log group and two cheap alarms.
 *
 * Run only through scripts/infra.ts (it plans first and refuses deletions,
 * replacements and lost bindings):
 *
 *   node --import tsx scripts/infra.ts plan aws-origin --stage production
 *
 * Production only. Needs the Cloudflare token and account (the tunnel, the
 * DNS record) and the AWS keys, both of which scripts/infra.ts provides.
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import * as AWS from "@alchemy.run/aws";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Alchemy from "alchemy";
import * as Output from "alchemy/Output";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { defaultSubnetIds } from "./src/default-subnets.ts";
import { ORIGIN, ORIGIN_APP_HOSTNAMES, ORIGIN_APP_INGRESS_ONLY, ORIGIN_PARAMETERS, ORIGIN_REGION, originHostScalingPolicy, originIngress } from "./src/origin-fleet.ts";
import { WORKSPACE_HOSTS, WORKSPACE_HOSTS_FIRECRACKER } from "./src/workspace-host-fleet.ts";
import { originUserData } from "./src/origin-user-data.ts";
import { stackState } from "./src/state.ts";

const repository = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const read = (path: string) => readFileSync(join(repository, path), "utf8");

const tags = { ytimesy: "origin" };

export default Alchemy.Stack(
	"ytimesy-origin",
	{
		providers: Layer.mergeAll(AWS.providers(), Cloudflare.providers()),
		state: stackState(),
	},
	Effect.gen(function* () {
		// The release bucket: private, objects named by their content hash.
		const bucket = yield* AWS.S3.Bucket("OriginReleases", {
			bucketName: ORIGIN.bucket,
			publicAccessBlock: {
				blockPublicAcls: true,
				ignorePublicAcls: true,
				blockPublicPolicy: true,
				restrictPublicBuckets: true,
			},
			tags,
		}).pipe(RemovalPolicy.protect());

		// The tunnel and its one hostname. The existing app and edge hostnames
		// are deliberately not here.
		const tunnel = yield* Cloudflare.Tunnel.Tunnel("OriginTunnel", {
			name: ORIGIN.tunnelName,
			ingress: originIngress(ORIGIN.hostname, [...ORIGIN_APP_HOSTNAMES, ...ORIGIN_APP_INGRESS_ONLY]),
		}).pipe(RemovalPolicy.protect());
		const zone = Cloudflare.Zone.Zone.lookup({ name: "ytimesy.com" });
		yield* Cloudflare.DNS.Record("OriginRoute", {
			zoneId: zone.zoneId,
			name: ORIGIN.hostname,
			type: "CNAME",
			content: Output.interpolate`${tunnel.tunnelId}.cfargotunnel.com`,
			proxied: true,
			comment: "ytimesy AWS origin",
		}).pipe(RemovalPolicy.protect());
		// The rehearsal app hostnames: new names only, never ytimesy.com itself.
		for (const [index, name] of ORIGIN_APP_HOSTNAMES.entries())
			yield* Cloudflare.DNS.Record(`AppRoute${index + 1}`, {
				zoneId: zone.zoneId,
				name,
				type: "CNAME",
				content: Output.interpolate`${tunnel.tunnelId}.cfargotunnel.com`,
				proxied: true,
				comment: "ytimesy app rehearsal host (AWS origin)",
			}).pipe(RemovalPolicy.protect());

		// The connector token, for the instance to read at boot.
		yield* AWS.SSM.Parameter("OriginTunnelToken", {
			name: ORIGIN_PARAMETERS.tunnelToken,
			type: "SecureString",
			tier: "Standard",
			value: tunnel.token,
			description: "cloudflared connector token for the ytimesy origin tunnel",
			tags,
		}).pipe(RemovalPolicy.protect());

		const role = yield* AWS.IAM.Role("OriginRole", {
			roleName: ORIGIN.role,
			description: "AWS origin: reads its release (S3), its settings (SSM under /ytimesy/origin) and writes logs",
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
			inlinePolicies: {
				// Wake or retire a workspace host (EC2 hosts are off by default): the Docker and Firecracker groups only, desired capacity only.
				"origin-workspace-host-scaling": originHostScalingPolicy([
					WORKSPACE_HOSTS.group,
					WORKSPACE_HOSTS_FIRECRACKER.group,
				]),
				"origin-release-and-settings": {
					Version: "2012-10-17",
					Statement: [
						{
							Effect: "Allow",
							Action: ["s3:GetObject"],
							Resource: [`arn:aws:s3:::${ORIGIN.bucket}/releases/*`],
						},
						{
							Effect: "Allow",
							Action: ["ssm:GetParameter", "ssm:GetParameters", "ssm:GetParametersByPath"],
							Resource: [
								`arn:aws:ssm:${ORIGIN_REGION}:*:parameter${ORIGIN.ssmPrefix}`,
								`arn:aws:ssm:${ORIGIN_REGION}:*:parameter${ORIGIN.ssmPrefix}/*`,
							],
						},
						{
							// SecureStrings use the AWS-managed key aws/ssm: decrypt only through SSM.
							Effect: "Allow",
							Action: ["kms:Decrypt"],
							Resource: ["*"],
							Condition: { StringEquals: { "kms:ViaService": `ssm.${ORIGIN_REGION}.amazonaws.com` } },
						},
					],
				},
			},
			tags,
		}).pipe(RemovalPolicy.protect());

		const profile = yield* AWS.IAM.InstanceProfile("OriginProfile", {
			instanceProfileName: ORIGIN.role,
			roleName: role.roleName,
			tags,
		}).pipe(RemovalPolicy.protect());

		const vpc = AWS.EC2.Vpc.lookup({ isDefault: true });
		const group = yield* AWS.EC2.SecurityGroup("OriginSecurityGroup", {
			vpcId: vpc.vpcId,
			groupName: ORIGIN.group,
			description: "AWS origin: no inbound rules (reached through an outbound Cloudflare Tunnel)",
			ingress: [],
			// egress omitted: the default allow-all outbound rule (the tunnel,
			// Supabase, the edge, model providers, S3, SSM, package registries).
			tags,
		}).pipe(RemovalPolicy.protect());

		yield* AWS.Logs.LogGroup("OriginLogs", {
			logGroupName: ORIGIN.logGroup,
			retention: "14 days",
			tags,
		}).pipe(RemovalPolicy.retain());

		const template = yield* AWS.AutoScaling.LaunchTemplate("OriginTemplate", {
			launchTemplateName: ORIGIN.template,
			imageId: AWS.EC2.ubuntu2404({ architecture: "arm64" }),
			instanceType: ORIGIN.instanceType,
			securityGroupIds: [group.groupId],
			instanceProfileName: profile.instanceProfileName,
			userData: originUserData({
				template: read("infra/origin/user-data.sh"),
				region: ORIGIN_REGION,
				bucket: ORIGIN.bucket,
				ssmPrefix: ORIGIN.ssmPrefix,
				logGroup: ORIGIN.logGroup,
				webPort: ORIGIN.webPort,
				edgePort: ORIGIN.edgePort,
				keepReleases: ORIGIN.keepReleases,
			}),
			metadataOptions: { httpTokens: "required", httpEndpoint: "enabled", httpPutResponseHopLimit: 1 },
			// patches/@alchemy.run__aws: passed through to EC2 as-is.
			blockDeviceMappings: [
				{ DeviceName: "/dev/sda1", Ebs: { VolumeSize: ORIGIN.rootGiB, VolumeType: "gp3", DeleteOnTermination: true } },
			],
			tags: { ...tags, Name: ORIGIN.group },
		}).pipe(RemovalPolicy.retain());

		const subnetIds = yield* defaultSubnetIds;

		// No scaling policy: scaling out doubles the bill, so a person grows it
		// (docs/aws-origin-runbook.md) when the CPU alarm says to.
		const fleet = yield* AWS.AutoScaling.AutoScalingGroup("OriginFleet", {
			autoScalingGroupName: ORIGIN.group,
			launchTemplate: template,
			subnetIds,
			minSize: ORIGIN.minSize,
			maxSize: ORIGIN.maxSize,
			healthCheckType: "EC2",
			healthCheckGracePeriod: "10 minutes",
			tags,
		}).pipe(RemovalPolicy.protect());

		// A failed EC2 status check (the group replaces the instance).
		yield* AWS.CloudWatch.Alarm("OriginStatusCheck", {
			name: "ytimesy-origin-status-check",
			AlarmDescription: "The origin instance failed its EC2 status check for 5 minutes",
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

		// Time to grow the instance (ORIGIN.instanceType).
		yield* AWS.CloudWatch.Alarm("OriginCpuHigh", {
			name: "ytimesy-origin-cpu-high",
			AlarmDescription: "Origin CPU above 80% for 15 minutes: grow ORIGIN.instanceType",
			Namespace: "AWS/EC2",
			MetricName: "CPUUtilization",
			Dimensions: [{ Name: "AutoScalingGroupName", Value: fleet.autoScalingGroupName }],
			Statistic: "Average",
			Period: 300,
			EvaluationPeriods: 3,
			Threshold: 80,
			ComparisonOperator: "GreaterThanOrEqualToThreshold",
			TreatMissingData: "notBreaching",
			tags,
		});

		return {
			group: fleet.autoScalingGroupName,
			bucket: bucket.bucketName,
			hostname: ORIGIN.hostname,
			tunnel: tunnel.tunnelId,
		};
	}),
);
