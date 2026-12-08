import type { AuthEmailBinding } from "../adapters/email";
import type { registerMemoryEmbeddings } from "../adapters/memory-embeddings";
import type { ArtifactsNamespace } from "../adapters/memory-repos";
import type { BackgroundJobRunner } from "./background-jobs";
import type { DeviceHub } from "./device-hub/device-hub-worker";
import type { ModelConversation } from "./executor";
import type { ProjectEnvironment } from "./project-environment";
import type { UserHub } from "./user-hub";
import type { YSquaredCrew } from "./y-squared-crew";

export interface EdgeExecutorEnvironment {
	CODEX_EGRESS: Fetcher;
	HYPERDRIVE: Hyperdrive;
	MODEL_CONVERSATIONS: DurableObjectNamespace<ModelConversation>;
	PROJECT_ENVIRONMENTS: DurableObjectNamespace<ProjectEnvironment>;
	BACKGROUND_JOBS: DurableObjectNamespace<BackgroundJobRunner>;
	/** Each user's push hub (turn status of their chats), by user id. */
	USER_HUBS: DurableObjectNamespace<UserHub>;
	/** Each computer's standing connection (device-hub/), by device id. */
	DEVICE_HUBS: DurableObjectNamespace<DeviceHub>;
	/** Each Y project's crew (thread status for Y² and its wakes), by project id. */
	Y_SQUARED_CREWS: DurableObjectNamespace<YSquaredCrew>;
	ENVIRONMENT_EXECUTION_ENABLED?: string;
	/** Turn runner boxes' thin-client API (docs/turn-runner-boxes.md); off unless users are named. */
	YTIMESY_BOX_TURN_USERS?: string;
	/** Ed25519 keys (base64) that sign box identities and per-turn grants; the box holds only the public one. */
	TURN_BOX_EDGE_PRIVATE_KEY?: string;
	TURN_BOX_EDGE_PUBLIC_KEY?: string;
	/** The AWS account (and role, default ytimesy-box) whose EC2 boxes may enroll. */
	TURN_BOX_AWS_ACCOUNT_ID?: string;
	TURN_BOX_AWS_ROLE?: string;
	/** EC2 workspace placement switch and rollout list (machine-provider.ts); off unless "1". */
	YTIMESY_EC2_WORKSPACES?: string;
	/** "on": load users' box turns are refused a Freestyle machine, to test the hand-off (src/domain/test-account.ts). */
	YTIMESY_LOAD_FREESTYLE_REFUSE?: string;
	YTIMESY_EC2_WORKSPACE_USERS?: string;
	/** EC2 workspace host base URLs and the key that signs their requests (ec2-workspace/live.ts reads them from process.env). */
	YTIMESY_EC2_WORKSPACE_HOSTS?: string;
	YTIMESY_WORKSPACE_HOST_SIGNING_KEY?: string;
	/** The signing root; the workspace host key is derived from it when no explicit key is set (workspace-host-key.ts). */
	BETTER_AUTH_SECRET?: string;
	/** "1": the EC2 hosts are the enrolled ones in workspace_host, not YTIMESY_EC2_WORKSPACE_HOSTS. */
	YTIMESY_WORKSPACE_HOSTS_FROM_DATABASE?: string;
	/** Workspace host enrollment (/host/v1): the tunnel slots and the token that reads their connector tokens (cloudflare.run.ts), and the AWS account (default TURN_BOX_AWS_ACCOUNT_ID). */
	WORKSPACE_HOST_TUNNELS?: string;
	WORKSPACE_HOST_TUNNEL_API_TOKEN?: string;
	YTIMESY_WORKSPACE_HOST_AWS_ACCOUNT_ID?: string;
	/** Per-user memory repos (Cloudflare Artifacts). */
	ARTIFACTS?: ArtifactsNamespace;
	/** Workers AI, for memory line embeddings. */
	AI?: Parameters<typeof registerMemoryEmbeddings>[0];
	/** Cloudflare Email Service; sends auth email without an API token. */
	EMAIL?: AuthEmailBinding;
}
