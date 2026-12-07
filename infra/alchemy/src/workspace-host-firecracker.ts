import { WORKSPACE_HOSTS, WORKSPACE_HOSTS_FIRECRACKER } from "./workspace-host-fleet.ts";
import { workspaceHostUserData } from "./workspace-host-user-data.ts";

const FC = WORKSPACE_HOSTS_FIRECRACKER;

/** Whether the opt-in Firecracker group is part of this stack: only with YTIMESY_WORKSPACE_HOSTS_FIRECRACKER=1. */
export const firecrackerHostsEnabled = (env: Record<string, string | undefined> = process.env) => env.YTIMESY_WORKSPACE_HOSTS_FIRECRACKER === "1";

/**
 * The launch template of the Firecracker group: the Docker one's image, security group, profile, tags and metadata
 * options, plus a second (provisioned data) volume and user data for the firecracker runtime. The instance is bare
 * metal, so there is no CPU option to set (nested virtualization lost VMs under load, see workspace-host-fleet.ts).
 */
export function firecrackerLaunchTemplate<SecurityGroup, Profile>(input: {
	readonly userData: Omit<Parameters<typeof workspaceHostUserData>[0], "runtime">;
	readonly securityGroupId: SecurityGroup;
	readonly instanceProfileName: Profile;
	readonly tags: Record<string, string>;
}) {
	return {
		launchTemplateName: FC.template,
		instanceType: FC.instanceType,
		securityGroupIds: [input.securityGroupId],
		instanceProfileName: input.instanceProfileName,
		userData: workspaceHostUserData({ ...input.userData, runtime: "firecracker" }),
		metadataOptions: { httpTokens: "required" as const, httpEndpoint: "enabled" as const, httpPutResponseHopLimit: 1 },
		blockDeviceMappings: [
			{ DeviceName: "/dev/sda1", Ebs: { VolumeSize: FC.rootGiB, VolumeType: "gp3", DeleteOnTermination: true } },
			{
				DeviceName: FC.dataDevice,
				Ebs: { VolumeSize: FC.dataGiB, VolumeType: "gp3", Iops: FC.dataIops, Throughput: FC.dataThroughputMiBps, DeleteOnTermination: true },
			},
		],
		tags: { ...input.tags, Name: FC.group },
	};
}

/**
 * The role statements a Firecracker host adds to the shared host role (only when the group is enabled): read the guest
 * artifacts, and scale its own group (a host retires itself or asks for another, like the Docker hosts do).
 */
export function firecrackerRoleStatements(): { Effect: "Allow"; Action: string[]; Resource: string | string[] }[] {
	return [
		{ Effect: "Allow", Action: ["s3:GetObject"], Resource: [`arn:aws:s3:::${FC.artifactBucket}/${FC.artifactPrefix}*`] },
		{
			Effect: "Allow",
			Action: ["autoscaling:SetDesiredCapacity", "autoscaling:TerminateInstanceInAutoScalingGroup"],
			Resource: `arn:aws:autoscaling:*:*:autoScalingGroup:*:autoScalingGroupName/${FC.group}`,
		},
	];
}

/** Hosts of the two groups never share a name: a group's name is also what a host's scaler is told to manage. */
export const groupsAreDistinct = (a: { group: string; template: string } = FC, b: { group: string; template: string } = WORKSPACE_HOSTS) => a.group !== b.group && a.template !== b.template;
