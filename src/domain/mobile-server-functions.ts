/**
 * The web app's server functions the phone app calls. A function's id on the wire
 * is the SHA-256 of where it is declared, which the server's build derives
 * the same way. An installed app cannot follow a rename, so
 * `src/features/sessions/mobile-server-functions.test.ts` in the repository
 * fails when one of these is moved, renamed or changes method.
 */
export type ServerFunction = {
	readonly file: string;
	readonly name: string;
	readonly method: "GET" | "POST";
};

const SESSIONS = "src/features/sessions/codex-session.fn.ts";
const AGENTS = "src/features/sessions/agent-session.fn.ts";
const PLANS = "src/features/sessions/subscription-accounts.fn.ts";
const GROK = "src/features/sessions/xai-subscription.fn.ts";
const PREVIEWS = "src/features/workspace/preview.fn.ts";
const PROJECTS = "src/features/projects/project.fn.ts";
const FILES = "src/features/workspace/explorer.fn.ts";
const USAGE = "src/features/workspace/subscription-usage.fn.ts";
const TRAINING = "src/features/workspace/training-consent.fn.ts";
const MEMORY = "src/features/workspace/memory.fn.ts";
const SECRETS = "src/features/workspace/project-secrets.fn.ts";
const NETWORK = "src/features/workspace/network-access.fn.ts";
const DIRECT_PUSH = "src/features/workspace/default-branch-push.fn.ts";
const MACHINES = "src/features/workspace/machine-size.fn.ts";
const PUSHES = "src/features/sessions/push-approval.fn.ts";

export const SERVER_FUNCTIONS = {
	listChats: { file: AGENTS, name: "listProjectAgentSessions", method: "GET" },
	archiveChat: {
		file: AGENTS,
		name: "deleteProjectAgentSession",
		method: "POST",
	},
	archived: { file: PROJECTS, name: "listArchivedFn", method: "GET" },
	restoreArchived: {
		file: PROJECTS,
		name: "restoreArchivedFn",
		method: "POST",
	},
	computers: {
		file: "src/features/local-devices/local-devices.fn.ts",
		name: "localDevicesFn",
		method: "GET",
	},
	readThreadAsk: { file: AGENTS, name: "readThreadAskFn", method: "GET" },
	answerThread: { file: AGENTS, name: "answerThreadFn", method: "POST" },
	readChat: { file: SESSIONS, name: "getCodexSessionDelta", method: "GET" },
	olderItems: { file: SESSIONS, name: "getOlderSessionItems", method: "GET" },
	itemDetail: { file: SESSIONS, name: "getSessionItemDetail", method: "GET" },
	send: { file: SESSIONS, name: "sendCodexSessionTask", method: "POST" },
	stop: { file: SESSIONS, name: "stopCodexSessionTurn", method: "POST" },
	removeQueued: {
		file: SESSIONS,
		name: "removeQueuedSessionMessage",
		method: "POST",
	},
	releaseQueued: {
		file: SESSIONS,
		name: "releaseQueuedSessionMessage",
		method: "POST",
	},
	pushStatus: { file: PUSHES, name: "pushApprovalStatusFn", method: "POST" },
	push: { file: PUSHES, name: "pushApprovedChangeFn", method: "POST" },
	cancelPush: { file: PUSHES, name: "cancelPushApprovalFn", method: "POST" },
	secrets: { file: SECRETS, name: "listProjectSecretsFn", method: "GET" },
	saveSecret: { file: SECRETS, name: "saveProjectSecretFn", method: "POST" },
	removeSecret: {
		file: SECRETS,
		name: "deleteProjectSecretFn",
		method: "POST",
	},
	sharedSecrets: {
		file: SECRETS,
		name: "listAccountSecretsFn",
		method: "GET",
	},
	removeSharedSecret: {
		file: SECRETS,
		name: "deleteAccountSecretFn",
		method: "POST",
	},
	network: { file: NETWORK, name: "readNetworkAccessFn", method: "GET" },
	saveNetwork: { file: NETWORK, name: "saveNetworkAccessFn", method: "POST" },
	directPush: {
		file: DIRECT_PUSH,
		name: "readDefaultBranchPushFn",
		method: "GET",
	},
	saveDirectPush: {
		file: DIRECT_PUSH,
		name: "saveDefaultBranchPushFn",
		method: "POST",
	},
	saveMachineSize: {
		file: MACHINES,
		name: "saveMachineSizeFn",
		method: "POST",
	},
	modelCatalog: {
		file: "src/features/sessions/model-catalog.fn.ts",
		name: "getAgentModelCatalog",
		method: "GET",
	},
	planAccounts: { file: PLANS, name: "getSubscriptionAccounts", method: "GET" },
	removePlanAccount: {
		file: PLANS,
		name: "removeSubscriptionAccountFn",
		method: "POST",
	},
	startChatgpt: { file: SESSIONS, name: "startChatgptSignIn", method: "POST" },
	pollChatgpt: { file: SESSIONS, name: "pollCodexLogin", method: "POST" },
	startGrok: { file: GROK, name: "startXaiSignIn", method: "POST" },
	pollGrok: { file: GROK, name: "pollXaiSignIn", method: "POST" },
	saveClaudeToken: {
		file: "src/features/sessions/claude-subscription.fn.ts",
		name: "saveClaudeSubscriptionFn",
		method: "POST",
	},
	previews: { file: PREVIEWS, name: "getWorkspacePreviews", method: "GET" },
	openPreview: {
		file: PREVIEWS,
		name: "openWorkspacePreviewFn",
		method: "POST",
	},
	sharePreview: {
		file: PREVIEWS,
		name: "setWorkspacePreviewSharingFn",
		method: "POST",
	},
	changes: { file: FILES, name: "readWorkspaceChangesFn", method: "GET" },
	files: { file: FILES, name: "listWorkspaceExplorerFn", method: "GET" },
	file: { file: FILES, name: "readWorkspacePreviewFn", method: "GET" },
	wakeMachine: {
		file: FILES,
		name: "resumeWorkspaceMachineFn",
		method: "POST",
	},
	chatgptUsage: {
		file: USAGE,
		name: "codexSubscriptionUsageFn",
		method: "GET",
	},
	claudeUsage: { file: USAGE, name: "claudePlanUsageFn", method: "GET" },
	grokUsage: { file: USAGE, name: "grokPlanUsageFn", method: "GET" },
	resizeMachine: {
		file: MACHINES,
		name: "resizeThreadMachineFn",
		method: "POST",
	},
	startIssueChat: {
		file: "src/features/pull-requests/issue-chat.fn.ts",
		name: "startIssueChatFn",
		method: "POST",
	},
	startPullRequestChat: {
		file: "src/features/pull-requests/pull-request-review.fn.ts",
		name: "startPullRequestReviewChat",
		method: "POST",
	},
	memory: { file: MEMORY, name: "readMemoryFn", method: "GET" },
	editMemory: { file: MEMORY, name: "editMemoryFn", method: "POST" },
	saveMemoryMode: { file: MEMORY, name: "saveMemoryModeFn", method: "POST" },
	privacyRegion: {
		file: "src/features/app/privacy-region.fn.ts",
		name: "readPrivacyRegionFn",
		method: "GET",
	},
	cloudConsent: { file: TRAINING, name: "readCloudConsentFn", method: "GET" },
	answerCloudConsent: {
		file: TRAINING,
		name: "answerCloudConsentFn",
		method: "POST",
	},
	trainingConsent: {
		file: TRAINING,
		name: "readTrainingConsentFn",
		method: "GET",
	},
	saveTrainingConsent: {
		file: TRAINING,
		name: "saveTrainingConsentFn",
		method: "POST",
	},
} as const satisfies Record<string, ServerFunction>;

/** What the server's build hashes into the function's id. */
export function serverFunctionSource(fn: ServerFunction) {
	return `${fn.file}--${fn.name}_createServerFn_handler`;
}
