/** Types for scaler.mjs, which the origin's host scaling (src/server/services/workspace-host-scaling.ts) shares. */
export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; token?: string };
export type AutoScalingGroupState = { desired: number; min: number; max: number; inService: number };

export function signAwsRequest(options: {
	method: string;
	host: string;
	path?: string;
	query?: string;
	headers?: Record<string, string>;
	body?: string;
	region: string;
	service: string;
	credentials: AwsCredentials;
	/** YYYYMMDDTHHMMSSZ */
	stamp: string;
}): { authorization: string; headers: Record<string, string> };
export function parseGroup(xml: string): AutoScalingGroupState | null;
export function instanceRoleCredentials(options?: { fetcher?: typeof fetch; now?: () => number }): () => Promise<AwsCredentials>;
export function autoscalingClient(options: {
	group: string;
	region?: string;
	credentials: () => Promise<AwsCredentials>;
	fetcher?: typeof fetch;
	now?: () => number;
}): {
	describeGroup(): Promise<AutoScalingGroupState | null>;
	setDesired(desired: number): Promise<string>;
	terminateSelf(instanceId: string): Promise<string>;
};
