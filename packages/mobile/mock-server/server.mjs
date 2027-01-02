// A stand-in for the product's server, for running the app without an account.
// It speaks the real wire: server functions at /_serverFn/<sha256 id> with
// seroval payloads (read and written by the same seroval the web app ships),
// the same Origin and cookie checks, the browser sign-in exchange, and the
// /api/agent/live socket's full-copy-then-deltas frames. All data is made up.
//
//   node mock-server/server.mjs [--port 8787]
//
// Resolves `seroval` and `ws` from the repository's node_modules.
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { answerUpdate, pickUpdate } from "./app-update.mjs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const modulesRoot = process.env.YTIMESY_NODE_MODULES_ROOT ?? resolve(here, "../../..");
const requireFromRepo = createRequire(resolve(modulesRoot, "package.json"));
const startRoot = dirname(requireFromRepo.resolve("@tanstack/react-start/package.json"));
const { fromJSON, toCrossJSON } = createRequire(resolve(startRoot, "package.json"))("seroval");
const { WebSocketServer } = requireFromRepo("ws");

const portArg = process.argv.indexOf("--port");
const PORT = Number(portArg > 0 ? process.argv[portArg + 1] : (process.env.PORT ?? 8787));
const STEP_MS = Number(process.env.MOCK_STEP_MS ?? 120);
const COOKIE_NAME = "better-auth.session_token";

const functionId = (file, name) =>
	createHash("sha256").update(`${file}--${name}_createServerFn_handler`).digest("hex");
const SESSIONS = "src/features/sessions/codex-session.fn.ts";
const AGENTS = "src/features/sessions/agent-session.fn.ts";
const PUSHES = "src/features/sessions/push-approval.fn.ts";
const EXPLORER = "src/features/workspace/explorer.fn.ts";
const PLANS = "src/features/sessions/subscription-accounts.fn.ts";
const GROK = "src/features/sessions/xai-subscription.fn.ts";
const PREVIEWS = "src/features/workspace/preview.fn.ts";
const USAGE = "src/features/workspace/subscription-usage.fn.ts";
const TRAINING = "src/features/workspace/training-consent.fn.ts";
const functions = new Map(
	[
		[AGENTS, "listProjectAgentSessions", "GET"],
		["src/features/pull-requests/issue-chat.fn.ts", "startIssueChatFn", "POST"],
		["src/features/pull-requests/pull-request-review.fn.ts", "startPullRequestReviewChat", "POST"],
		["src/features/workspace/memory.fn.ts", "readMemoryFn", "GET"],
		["src/features/workspace/memory.fn.ts", "editMemoryFn", "POST"],
		["src/features/workspace/memory.fn.ts", "saveMemoryModeFn", "POST"],
		["src/features/workspace/machine-size.fn.ts", "resizeThreadMachineFn", "POST"],
		[AGENTS, "deleteProjectAgentSession", "POST"],
		[AGENTS, "readThreadAskFn", "GET"],
		["src/features/local-devices/local-devices.fn.ts", "localDevicesFn", "GET"],
		[AGENTS, "answerThreadFn", "POST"],
		[SESSIONS, "getCodexSessionDelta", "GET"],
		[SESSIONS, "getSessionItemDetail", "GET"],
		[PUSHES, "pushApprovalStatusFn", "POST"],
		[PUSHES, "pushApprovedChangeFn", "POST"],
		[PUSHES, "cancelPushApprovalFn", "POST"],
		["src/features/workspace/project-secrets.fn.ts", "listProjectSecretsFn", "GET"],
		["src/features/workspace/project-secrets.fn.ts", "saveProjectSecretFn", "POST"],
		["src/features/workspace/project-secrets.fn.ts", "deleteProjectSecretFn", "POST"],
		["src/features/workspace/project-secrets.fn.ts", "listAccountSecretsFn", "GET"],
		["src/features/workspace/project-secrets.fn.ts", "deleteAccountSecretFn", "POST"],
		["src/features/workspace/network-access.fn.ts", "readNetworkAccessFn", "GET"],
		["src/features/workspace/network-access.fn.ts", "saveNetworkAccessFn", "POST"],
		["src/features/workspace/default-branch-push.fn.ts", "readDefaultBranchPushFn", "GET"],
		["src/features/workspace/default-branch-push.fn.ts", "saveDefaultBranchPushFn", "POST"],
		["src/features/workspace/machine-size.fn.ts", "saveMachineSizeFn", "POST"],
		[SESSIONS, "getOlderSessionItems", "GET"],
		[SESSIONS, "sendCodexSessionTask", "POST"],
		[SESSIONS, "stopCodexSessionTurn", "POST"],
		[SESSIONS, "removeQueuedSessionMessage", "POST"],
		[SESSIONS, "releaseQueuedSessionMessage", "POST"],
		[EXPLORER, "readWorkspaceChangesFn", "GET"],
		[EXPLORER, "listWorkspaceExplorerFn", "GET"],
		[EXPLORER, "readWorkspacePreviewFn", "GET"],
		[EXPLORER, "resumeWorkspaceMachineFn", "POST"],
		[USAGE, "codexSubscriptionUsageFn", "GET"],
		["src/features/app/privacy-region.fn.ts", "readPrivacyRegionFn", "GET"],
		[TRAINING, "readCloudConsentFn", "GET"],
		[TRAINING, "answerCloudConsentFn", "POST"],
		[TRAINING, "readTrainingConsentFn", "GET"],
		[TRAINING, "saveTrainingConsentFn", "POST"],
		[USAGE, "claudePlanUsageFn", "GET"],
		[USAGE, "grokPlanUsageFn", "GET"],
		[PREVIEWS, "getWorkspacePreviews", "GET"],
		[PREVIEWS, "openWorkspacePreviewFn", "POST"],
		[PREVIEWS, "setWorkspacePreviewSharingFn", "POST"],
		[PLANS, "getSubscriptionAccounts", "GET"],
		[PLANS, "removeSubscriptionAccountFn", "POST"],
		["src/features/projects/project.fn.ts", "listArchivedFn", "GET"],
		["src/features/projects/project.fn.ts", "restoreArchivedFn", "POST"],
		[SESSIONS, "startChatgptSignIn", "POST"],
		[SESSIONS, "pollCodexLogin", "POST"],
		[GROK, "startXaiSignIn", "POST"],
		[GROK, "pollXaiSignIn", "POST"],
		["src/features/sessions/claude-subscription.fn.ts", "saveClaudeSubscriptionFn", "POST"],
		["src/features/sessions/model-catalog.fn.ts", "getAgentModelCatalog", "GET"],
	].map(([file, name, method]) => [functionId(file, name), { name, method }]),
);

const reasoning = {
	levels: [
		{ id: "low", label: "low" },
		{ id: "medium", label: "medium" },
		{ id: "high", label: "high" },
	],
	defaultLevelId: "medium",
};
/** The ChatGPT plan's models: bare ids. */
const MODELS = [
	{ id: "gpt-6.1-sol", label: "GPT-6.1 Sol", contextCapacity: 272_000, supportsFastMode: true, speeds: [{ id: "fast", priceMultiple: 2 }], reasoning },
	{ id: "gpt-6-astra", label: "GPT-6 Astra", reasoning: { levels: [{ id: "high", label: "high" }], defaultLevelId: "high" } },
];
/** The other runtime's: the Claude plan, then models on API keys ("api/<connection>/<model>"). */
const KEY = "33333333-3333-4333-8333-333333333333";
const API_MODELS = [
	{ id: "claude-code/claude-opus-5-5", label: "Claude Opus 5.5" },
	{ id: "claude-code/claude-sonnet-5-5", label: "Claude Sonnet 5.5" },
	{ id: `api/${KEY}/${encodeURIComponent("x-ai/grok-4.7")}`, label: "Grok 4.7 · OpenRouter" },
	{ id: `api/${KEY}/${encodeURIComponent("google/gemini-3-pro")}`, label: "Gemini 3 Pro · OpenRouter" },
	{ id: `api/${KEY}/${encodeURIComponent("anthropic/claude-haiku-5.5")}`, label: "Claude Haiku 5.5 · OpenRouter", contextCapacity: 400_000 },
];

const DIFF = [
	"diff --git a/tests/checkout.test.ts b/tests/checkout.test.ts",
	"index 1a2b3c4..5d6e7f8 100644",
	"--- a/tests/checkout.test.ts",
	"+++ b/tests/checkout.test.ts",
	"@@ -12,7 +12,8 @@ describe(\"checkout\", () => {",
	"   it(\"charges once\", async () => {",
	"     const cart = await seedCart();",
	"-    await sleep(500);",
	"+    await waitFor(() => cart.ready);",
	"+    expect(cart.total).toBe(4200);",
	"     await checkout(cart);",
	"   });",
].join("\n");

let state;

function seed() {
	const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
	const web = "11111111-1111-4111-8111-111111111111";
	const api = "2b2b2b2b-2222-4222-8222-22222222222c";
	state = {
		sessions: new Set(["test"]),
		codes: new Map(),
		requests: [],
		strict: false,
		training: null,
		projects: [
			{ id: web, name: "web", fullName: "acme/web", branch: "main", repositoryId: 1, installationId: 1, yEnabled: true, ySquaredId: "aaaaaaaa-0000-4000-8000-0000000000y2".replace("y2", "f2") },
			{ id: api, name: "api", fullName: "acme/api", branch: "main", repositoryId: 2, installationId: 1 },
		],
		chats: new Map(),
		archived: [],
		secrets: [
			{ id: "s1", projectId: web, name: "STRIPE_SECRET_KEY", kind: "runtime", hint: "••••9fTz", updatedAt: minutesAgo(9000) },
			{ id: "s2", projectId: web, name: "MAIL_FROM", kind: "environment", hint: "••••.com", updatedAt: minutesAgo(9000) },
		],
		sharedSecrets: [{ id: "a1", name: "NPM_TOKEN", kind: "build", hint: "••••k2Lw", updatedAt: minutesAgo(90000) }],
		network: { mode: "full", domains: [] },
		directPush: false,
		setupFailed: false,
		merged: new Set(),
		pulls: PULLS(),
		issues: ISSUES(),
		memories: MEMORIES(),
		memoryMode: "spec",
		deletions: 0,
		githubConnected: true,
		githubInstalled: true,
		made: [],
		/** May ytimesy create repositories: "yes", "ask" (the person has yet to approve), or "no". */
		creation: "yes",
		githubStates: new Set(),
		plans: new Set(["codex", "claude"]),
		/** Codes shown and not used yet, by plan; true once the maker's page was opened. */
		logins: new Map(),
		/** The app on every machine: not running until an agent is asked to. */
		terminal: null,
		app: { running: false, shareUrl: null, opened: 0 },
	};
	addChat({
		id: "aaaaaaaa-0000-4000-8000-0000000000f2",
		projectId: web,
		role: "y2",
		title: "Super agent",
		turnStatus: "completed",
		updatedAt: minutesAgo(3),
		items: [
			{ kind: "userMessage", id: "u1", text: "Start a dark mode toggle and fix the flaky checkout test. Only interrupt me for decisions." },
			{ kind: "agentMessage", id: "a1", text: "Started web-2 (dark mode toggle) and web-1 (flaky checkout test), each on its own cloud machine. I'll stay quiet until one needs you or finishes." },
		],
	});
	state.chats.get("aaaaaaaa-0000-4000-8000-0000000000f2").threadNumber = null;
	state.nextThread = 1;
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000001",
		projectId: web,
		title: "Fix flaky checkout test",
		turnStatus: "completed",
		updatedAt: minutesAgo(42),
		workingBranch: "fix/flaky-checkout",
		workspaceId: "44444444-4444-4444-8444-444444444444",
		items: [
			{ kind: "userMessage", id: "u1", text: "The checkout test fails about one run in five. Find out why and fix it." },
			{ kind: "reasoning", id: "r1", summaries: ["**Looking at the test**\nThe test sleeps for a fixed 500 ms."], durationSeconds: 6 },
			{ kind: "commandExecution", id: "c1", command: "pnpm vitest run tests/checkout.test.ts", cwd: "/repo", status: "completed", output: "FAIL tests/checkout.test.ts\n  charges once\n    expected 4200, received 0", exitCode: 1 },
			{
				kind: "fileChange",
				id: "f1",
				status: "completed",
				changes: [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }],
			},
			{ kind: "commandExecution", id: "c2", command: "pnpm vitest run tests/checkout.test.ts", cwd: "/repo", status: "completed", output: "PASS tests/checkout.test.ts (20 runs)", exitCode: 0 },
			{
				kind: "agentMessage",
				id: "a1",
				text: [
					"## Fixed",
					"",
					"The test raced the cart seed: it slept for a fixed `500 ms`, and the seed sometimes took longer.",
					"",
					"- Replaced the sleep with `waitFor(() => cart.ready)`",
					"- Added an assertion on the total",
					"",
					"```ts",
					"await waitFor(() => cart.ready);",
					"expect(cart.total).toBe(4200);",
					"expect(cart.lines.map((line) => line.price)).toEqual([1200, 1400, 1600]);",
					"```",
					"",
					"| Runs | Before | After |",
					"| --- | --- | --- |",
					"| 20 | 16 pass | 20 pass |",
				].join("\n"),
			},
			{ kind: "notice", id: "n1", message: "", pullRequest: { state: "opened", number: 128, url: "https://github.com/acme/web/pull/128", draft: false, created: true } },
		],
	});
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000002",
		projectId: web,
		title: "Add dark mode toggle",
		turnStatus: "running",
		updatedAt: minutesAgo(1),
		workingSince: minutesAgo(1),
		workingBranch: "feat/dark-mode",
		workspaceId: "55555555-5555-4555-8555-555555555555",
		items: [
			{ kind: "userMessage", id: "u1", text: "Add a dark mode toggle to settings." },
			{ kind: "plan", id: "p1", text: "", todos: [{ text: "Add theme context", status: "completed" }, { text: "Build the toggle", status: "in_progress" }, { text: "Persist the choice", status: "pending" }] },
			{ kind: "commandExecution", id: "c1", command: "pnpm typecheck", cwd: "/repo", status: "inProgress", output: null, exitCode: null },
		],
	});
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000003",
		projectId: api,
		title: "Pick a database",
		turnStatus: "completed",
		waitingOn: "question",
		updatedAt: minutesAgo(180),
		items: [
			{ kind: "userMessage", id: "u1", text: "Set up persistence for the orders service." },
			{ kind: "userQuestion", id: "q1", questions: [{ question: "Which database should orders use?", header: "Database", options: [{ label: "Postgres", description: "Already used by billing" }, { label: "SQLite", description: "Simplest to run" }] }] },
		],
	});
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000004",
		projectId: api,
		title: "Upgrade dependencies",
		turnStatus: "failed",
		waitingOn: "failed",
		updatedAt: minutesAgo(60 * 26),
		items: [
			{ kind: "userMessage", id: "u1", text: "Upgrade all dependencies." },
			{ kind: "error", id: "e1", message: "The model stopped responding.", cause: "Upstream timeout" },
		],
	});
	seedMore(minutesAgo);
}

/** A reply with every kind of card, whose helper is still at work. */
const card = (spec) => `\`\`\`artifact\n${JSON.stringify(spec)}\n\`\`\``;
const CARDS = [
	"::finished build-1 compared the two hosts in `docs/hosting.md`.",
	"",
	"Moving saves about a third. **Pick one before Friday.**",
	"",
	card({ type: "stat", title: "This month", stats: [{ label: "Hosting cost", value: "$412", delta: "-31%" }, { label: "Requests", value: 128400, delta: "+12%" }] }),
	"",
	card({ type: "table", title: "What changes", columns: ["Part", "After the move"], rows: [["Region", "Frankfurt and Ohio"], ["Backups", "Daily, kept 30 days"]] }),
	"",
	card({ type: "bar", title: "Cost per month ($)", x: ["Sep", "Oct", "Nov", "Dec"], series: [{ name: "Now", y: [380, 395, 404, 412] }, { name: "After", y: [262, 270, 279, 284] }] }),
	"",
	card({ type: "line", title: "Response time (ms)", x: ["Mon", "Tue", "Wed", "Thu", "Fri"], series: [{ name: "p95", y: [212, 198, 205, 176, 168] }] }),
	"",
	card({ type: "checklist", title: "Before the move", items: [{ text: "Copy the database", done: true }, { text: "Point the domain at the new host" }] }),
	"",
	card({ type: "html", title: "How a request travels", html: '<div class="yt-stack"><div class="yt-card">Browser</div><div class="yt-card">Edge cache</div><div class="yt-card">API</div></div>' }),
	"",
	":needs-you: Choose the region.",
].join("\n");

/** Threads for the cards the first five do not show, and one long transcript. */
function seedMore(minutesAgo) {
	const [web, api] = state.projects.map(({ id }) => id);

	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000005",
		projectId: web,
		title: "Release the billing fix",
		turnStatus: "completed",
		waitingOn: "push",
		updatedAt: minutesAgo(12),
		items: [
			{ kind: "userMessage", id: "u1", text: "Ship the billing rounding fix to main." },
			{ kind: "agentMessage", id: "a1", text: "The fix is ready and its tests pass. It needs your go to reach `main`." },
			{ kind: "pushApproval", id: "push1", requestId: "req-1", repo: "acme/web", branch: "main", commits: 2, summary: "Rounds invoice totals once, at the end, instead of per line." },
		],
	});
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000006",
		projectId: api,
		title: "Send receipts by email",
		turnStatus: "completed",
		waitingOn: "secret",
		updatedAt: minutesAgo(25),
		items: [
			{ kind: "userMessage", id: "u1", text: "Email a receipt after each order." },
			{ kind: "secretRequest", id: "s1", secrets: [{ name: "RESEND_API_KEY", secretKind: "runtime", reason: "Sends the receipts" }, { name: "MAIL_FROM", secretKind: "environment", reason: "The address receipts come from" }] },
		],
	});
	const long = [];
	for (let turn = 1; turn <= 60; turn++)
		long.push(
			{ kind: "userMessage", id: `u${turn}`, text: `Step ${turn}: move the next route to the new router.` },
			{ kind: "commandExecution", id: `c${turn}`, command: `pnpm vitest run routes/${turn}`, cwd: "/repo", status: "completed", output: `PASS routes/${turn}.test.ts`, exitCode: 0 },
			{ kind: "fileChange", id: `f${turn}`, status: "completed", changes: [{ path: `src/routes/route-${turn}.ts`, change: "update", additions: turn, deletions: 2, preview: DIFF }] },
			{ kind: "agentMessage", id: `a${turn}`, text: `Route ${turn} now uses the new router.\n\n- Loader moved\n- Tests pass` },
		);
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000007",
		projectId: web,
		title: "Move routes to the new router",
		turnStatus: "completed",
		updatedAt: minutesAgo(60 * 5),
		workingBranch: "refactor/router",
		workspaceId: "66666666-6666-4666-8666-666666666666",
		items: long,
	});
}

/** Only when asked: one more row would push the oldest threads off a small phone's list. */
function seedCards() {
	const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
	const [web] = state.projects.map(({ id }) => id);
	addChat({
		id: "aaaaaaaa-0000-4000-8000-000000000008",
		projectId: web,
		title: "Compare hosting plans",
		turnStatus: "completed",
		workingSince: minutesAgo(2),
		updatedAt: minutesAgo(2),
		items: [
			{ kind: "userMessage", id: "u1", text: "Should we move hosts?" },
			{ kind: "agentMessage", id: "a1", text: CARDS },
		],
	});
}

/** An account made a minute ago: no GitHub, no project, no plan. */
/** What apps reported going wrong: kept over a reset, for an app that starts again. */
const ERRORS = [];

function seedNew() {
	seed();
	Object.assign(state, { projects: [], chats: new Map(), githubConnected: false, githubInstalled: false, plans: new Set() });
}

// ---- a computer of the person's, whose threads the account has no record of ----

const DEVICE = "44444444-4444-4444-8444-444444444444";
const COMPUTER_PROJECT = "local-0123456789abcdef";
const COMPUTER_MODEL = "local/claude-code/claude-opus-5-5";
const FOLDER = "folder-shop";

/** `mode`: on, ask (it waits for `/__test/allow`), off, or nostarts. */
function seedComputer(mode) {
	state.computer = { mode, allowed: mode === "ask" ? null : true, asked: 0, waiting: [] };
	const at = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
	const add = (chat) => addChat({ deviceId: DEVICE, projectId: COMPUTER_PROJECT, listedModelId: COMPUTER_MODEL, turnStatus: "idle", ...chat });
	add({
		id: "c0c0c0c0-0000-4000-8000-000000000001",
		title: "Speed up the shop page",
		updatedAt: at(3),
		items: [
			...Array.from({ length: 30 }, (_, index) => [
				{ kind: "userMessage", id: `shop-q${index}`, text: `Shop question ${index + 1}` },
				{ kind: "agentMessage", id: `shop-a${index}`, text: `Shop answer ${index + 1}` },
			]).flat(),
			{ kind: "userMessage", id: "shop-ask", text: "Why is the shop page slow?" },
			{ kind: "agentMessage", id: "shop-reply", text: "It loads every product image at once. I made them load as you scroll." },
		],
	});
	add({ id: "c0c0c0c0-0000-4000-8000-000000000002", title: "Tidy my notes", projectId: null, group: "notes", updatedAt: at(5), items: [{ kind: "userMessage", id: "notes-q", text: "Tidy my notes" }, { kind: "agentMessage", id: "notes-a", text: "Sorted by month." }] });
}

/** The relay's answer: lines that end with an end or an error. */
const relayed = (response, line) => {
	response.writeHead(200, { "content-type": "application/x-ndjson" });
	response.end(`${JSON.stringify(line)}\n${line.t === "result" ? `${JSON.stringify({ t: "end" })}\n` : ""}`);
};

async function answerAsComputer(path, body, response) {
	const { computer } = state;
	const refuse = (status, error) => send(response, status, { error });
	const fails = (code) => relayed(response, { t: "error", code });
	const result = (data) => relayed(response, { t: "result", data });
	if (!computer) return refuse(404, "unavailable");
	if (body.deviceId !== DEVICE) return refuse(404, "computer-gone");
	if (computer.mode === "off") return refuse(404, "computer-off");
	const args = body.args ?? {};
	const known = { page: ["beforeId", "turns"], detail: ["itemId"], list: ["cursor", "limit"], send: ["newChat"], stop: [], place: ["newChat"], queued: ["act"] }[body.op];
	if (!known || Object.keys(args).some((key) => !known.includes(key))) return refuse(400, "bad-request");
	if (computer.allowed === null) {
		computer.asked += 1;
		await new Promise((done) => computer.waiting.push(done));
	}
	if (!computer.allowed) return fails("denied");
	const id = path.endsWith("/read") ? body.sessionId : body.chatId;
	const chat = state.chats.get(id);
	if (id && !args.newChat && !chat?.deviceId) return fails("not-found");
	const queuedOf = () => chat.items.filter((item) => item.queued).map(({ queued: _queued, ...item }) => item);
	const stateOf = ({ turnStatus }) => (turnStatus === "running" || turnStatus === "failed" ? turnStatus : "idle");
	switch (body.op) {
		case "list":
			return result({
				rows: [...state.chats.values()].filter((c) => c.deviceId).map((c) => ({ id: c.id, title: c.title, state: stateOf(c), updatedAt: Date.parse(c.updatedAt), group: c.group ?? "shop", ...(c.projectId ? { projectId: c.projectId } : {}), model: c.listedModelId })),
				groups: [],
				folders: [{ id: FOLDER, name: "shop" }],
				projects: [{ id: COMPUTER_PROJECT, name: "shop", y2: false, y2ChatId: "none", folderId: FOLDER }],
			});
		case "page": {
			const settled = chat.items.filter((item) => !item.queued);
			const end = args.beforeId ? settled.findIndex((item) => item.id === args.beforeId) : settled.length;
			if (end < 0) return result({ items: [], hasOlderItems: false, restart: true });
			const first = Math.max(0, end - PAGE);
			return result({ items: settled.slice(first, end).map((item, index) => ({ position: first + index, rev: 1, item })), hasOlderItems: first > 0, itemsRev: chat.itemsRev, state: stateOf(chat), queued: queuedOf(), model: chat.listedModelId });
		}
		case "detail":
			return result({ item: chat.items.find((item) => item.id === args.itemId) });
		case "place":
			return args.newChat?.folderId !== FOLDER ? fails("not-found") : computer.mode === "nostarts" ? fails("starts-off") : result({ chatId: randomUUID() });
		case "send": {
			const { v, text: said, modelId, variant: _variant, ...more } = body.payload ?? {};
			if (v !== 1 || !said || !modelId?.startsWith("local/") || Object.keys(more).length) return refuse(400, "bad-request");
			if (args.newChat) addChat({ id, deviceId: DEVICE, projectId: COMPUTER_PROJECT, title: said.slice(0, 48), turnStatus: "idle", updatedAt: new Date().toISOString(), items: [] });
			const to = state.chats.get(id);
			to.listedModelId = modelId;
			// As a computer: the message is in its copy a moment after it was taken.
			if (to.turnStatus === "running") update(to, (c) => c.items.push({ kind: "userMessage", id: body.messageId, text: said, queued: true }));
			else setTimeout(() => startTurn(to, said, body.messageId), 600);
			return result({ status: "accepted" });
		}
		case "stop":
			callFunction("stopCodexSessionTurn", { sessionId: id });
			return result({ stopped: true });
		case "queued":
			callFunction(args.act === "remove" ? "removeQueuedSessionMessage" : "releaseQueuedSessionMessage", { sessionId: id, messageId: body.messageId });
			return result({ done: true, queued: queuedOf() });
	}
}

const text = (value) => ({ kind: "text", text: value });
/** The checkout on every machine. */
const FILES = {
	"README.md": text("# Web\n\nThe shop's front end.\n\n- `pnpm dev` starts it\n- `pnpm test` runs the checks\n"),
	"package.json": text('{\n  "name": "web",\n  "private": true\n}\n'),
	"public/logo.png": { kind: "image", dataUrl: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==" },
	"src/server/routes/orders.ts": text(["import { db } from \"../db\";", "", "/** Every order, the newest first. */", "export async function listOrders(limit = 50) {", "\treturn db.order.findMany({ take: limit });", "}", ""].join("\n")),
	"src/cart.ts": text("export const total = (items: number[]) =>\n\titems.reduce((sum, price) => sum + price, 0);\n"),
	"tests/checkout.test.ts": text("it(\"charges once\", async () => {});\n"),
};

const REPOSITORIES = [
	{ installationId: 1, repositoryId: 1, fullName: "acme/web", defaultBranch: "main", private: true },
	{ installationId: 1, repositoryId: 2, fullName: "acme/api", defaultBranch: "main", private: true },
	{ installationId: 1, repositoryId: 3, fullName: "acme/docs", defaultBranch: "main", private: false },
	{ installationId: 2, repositoryId: 4, fullName: "test-person/notes", defaultBranch: "trunk", private: true },
];

function addProject(repository) {
	const project = { id: randomUUID(), name: repository.fullName.split("/")[1], fullName: repository.fullName, branch: repository.defaultBranch, repositoryId: repository.repositoryId, installationId: repository.installationId };
	state.projects.push(project);
	return project;
}

/** Signing in to a plan by code: it waits until the maker's page was opened. */
function startLogin(plan, page, fresh = false) {
	const code = fresh ? "WXYZ-5678" : (state.logins.get(plan)?.code ?? "WXYZ-1234");
	state.logins.set(plan, { approved: false, page, code });
	return pollLogin(plan);
}
function pollLogin(plan) {
	const login = state.logins.get(plan);
	if (!login) return { status: "none" };
	if (!login.approved) return { status: "pending", userCode: login.code, verificationUrl: login.page };
	state.logins.delete(plan);
	state.plans.add(plan);
	return { status: "connected" };
}

const person = (login) => ({ login, avatarUrl: null, bot: false });
const ISSUES = () => [
	{ number: 140, title: "Cart total ignores the discount", labels: [{ name: "bug", color: "d73a4a" }], waiting: true, body: "Add `SAVE10` and the total stays the same.\n\n1. Add a shirt\n2. Enter the code", comments: [{ login: "sam", body: "Same on my phone." }] },
	{ number: 137, title: "Remember the chosen theme", labels: [{ name: "enhancement", color: "a2eeef" }, { name: "good first issue", color: "7057ff" }], body: "It resets on every visit.", comments: [] },
	{ number: 120, title: "Typo on the pricing page", labels: [], body: "", closed: "completed", comments: [] },
].map((issue) => ({ waiting: false, closed: null, ...issue }));

const listedIssue = (issue) => ({
	number: issue.number,
	title: issue.title,
	url: `https://github.com/acme/web/issues/${issue.number}`,
	state: issue.closed ? "closed" : "open",
	stateReason: issue.closed,
	author: person("acme-dev"),
	labels: issue.labels,
	assignees: [],
	comments: issue.comments.length,
	createdAt: new Date(Date.now() - 2 * 86_400_000).toISOString(),
	updatedAt: new Date(Date.now() - (200 - issue.number) * 60_000).toISOString(),
	waiting: issue.waiting,
	pullRequests: [],
});
const issueDetail = (issue) => ({
	...listedIssue(issue),
	body: issue.body,
	viewer: "test-person",
	linkedPullRequests: issue.number === 137 ? [{ number: 131, title: state.pulls[1].title, url: "https://github.com/acme/web/pull/131", state: "open" }] : [],
	conversation: issue.comments.map((comment, index) => ({ id: index + 1, author: person(comment.login), body: comment.body, createdAt: new Date(Date.now() - 3_600_000).toISOString(), url: null })),
});

const MEMORIES = () => ({
	"MEMORY.md": "# Memory\n\n- [[notes]] habits\n",
	"personal/notes.md": "# Notes\n\n- Use pnpm, not npm [scope: always; source: manual; added: 2026-12-01]\n- Prefers short replies [source: manual; added: 2026-12-02]\n",
	"projects/acme-web--1/deploy.md": "# Deploy\n\n- Releases go out from main [source: manual; added: 2026-12-03]\n",
});

const SETTINGS_DIFF = [
	"diff --git a/src/settings/theme.tsx b/src/settings/theme.tsx",
	"--- a/src/settings/theme.tsx",
	"+++ b/src/settings/theme.tsx",
	"@@ -8,5 +8,8 @@ export function ThemeSetting() {",
	"   const [theme, setTheme] = useState(\"light\");",
	"-  return <Select value={theme} />;",
	"+  const dark = theme === \"dark\";",
	"+  useEffect(() => {",
	"+    localStorage.setItem(\"theme\", theme);",
	"+  }, [theme]);",
	"+  return <Switch on={dark} onChange={setTheme} />;",
	" }",
].join("\n");

const PULLS = () => [
	{
		number: 128, title: "Fix flaky checkout test", author: "test-person", head: "fix/flaky-checkout", waiting: true, state: "open",
		checks: [["Lint", "passed"], ["Unit tests", "passed"], ["Preview", "passed"]],
		body: "The test raced the cart seed.\n\n- Waits for `cart.ready` instead of sleeping\n- Asserts the total",
		reviews: [["sam", "APPROVED"]],
		conversation: [{ kind: "review", login: "sam", reviewState: "APPROVED", body: "Good catch. The sleep was hiding the race." }],
		files: [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }],
	},
	{
		number: 131, title: "Add dark mode toggle to settings", author: "acme-dev", head: "feat/dark-mode", waiting: false, state: "open",
		checks: [["Unit tests", "failed"], ["Lint", "passed"], ["Preview", "passed"]],
		body: "Adds the toggle and keeps the choice.",
		reviews: [["sam", "CHANGES_REQUESTED"]],
		conversation: [
			{ kind: "review", login: "sam", reviewState: "CHANGES_REQUESTED", body: "Nice. One thing before this goes in." },
			{ kind: "inline", login: "sam", body: "This runs on the server too, where there is no `localStorage`.", path: "src/settings/theme.tsx", line: 11, side: "RIGHT", thread: { id: "thread-1", resolved: false }, diffHunk: "@@ -8,5 +8,8 @@\n+  const dark = theme === \"dark\";\n+  useEffect(() => {\n+    localStorage.setItem(\"theme\", theme);" },
		],
		files: [{ path: "src/settings/theme.tsx", change: "update", additions: 5, deletions: 1, preview: SETTINGS_DIFF }],
	},
	{
		number: 119, title: "Faster product search", author: "acme-dev", head: "perf/search", waiting: false, state: "merged",
		checks: [["Lint", "passed"]], body: "", reviews: [], conversation: [],
		files: [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }],
	},
	{
		number: 133, title: "Round cart prices once", author: "acme-dev", head: "fix/rounding", waiting: false, state: "open", conflicts: true,
		checks: [["Lint", "passed"], ["Unit tests", "passed"]], body: "Totals were rounded twice.", reviews: [], conversation: [],
		files: [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }],
	},
	{
		number: 135, title: "Show stock on the product page", author: "acme-dev", head: "feat/stock", waiting: false, state: "open",
		checks: [["Lint", "passed"], ["Unit tests", "passed"]], body: "Says how many are left.", reviews: [], conversation: [],
		files: [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }],
	},
].map((pull) => ({ ...pull, conversation: pull.conversation.map((entry, index) => ({ databaseId: pull.number * 100 + index, ...entry })) }));

const countOf = (pull, wanted) => pull.checks.filter(([, how]) => how === wanted).length;
const listedPull = (pull) => ({
	number: pull.number,
	title: pull.title,
	url: `https://github.com/acme/web/pull/${pull.number}`,
	author: pull.author,
	authorAvatarUrl: null,
	draft: false,
	state: pull.state,
	head: pull.head,
	base: "main",
	updatedAt: new Date(Date.now() - pull.number * 60_000).toISOString(),
	labels: [],
	checks: pull.state === "open" ? { passed: countOf(pull, "passed"), failed: countOf(pull, "failed"), pending: countOf(pull, "pending") } : null,
	review: pull.reviews.length ? { kind: pull.reviews.at(-1)[1] === "APPROVED" ? "approved" : "changes", by: person(pull.reviews.at(-1)[0]) } : null,
	additions: pull.files[0].additions,
	deletions: pull.files[0].deletions,
	waiting: pull.waiting,
});

const pullDetail = (pull) => ({
	...listedPull(pull),
	body: pull.body,
	headSha: "5d6e7f8",
	createdAt: new Date(Date.now() - 86_400_000).toISOString(),
	mergeable: !pull.conflicts,
	mergeableState: pull.conflicts ? "dirty" : "clean",
	changedFiles: pull.files.length,
	comments: pull.conversation.length,
	viewer: "test-person",
	requestedReviewers: [],
	checks: pull.checks.map(([name, how], index) => ({ name, state: how, url: "https://github.com/acme/web/actions", job: { runId: 1, jobId: index + 1 } })),
	reviews: pull.reviews.map(([author, how]) => ({ author, state: how, submittedAt: null })),
	files: pull.files,
	conversation: pull.conversation.map(({ login, ...entry }) => ({ id: `${entry.kind}:${entry.databaseId}`, createdAt: new Date(Date.now() - 3_600_000).toISOString(), url: null, inReplyTo: null, thread: null, ...entry, author: person(login) })),
	participants: [],
});

/** What the page can change, as GitHub would take it. */
function changePull(pull, body) {
	const say = (entry) => pull.conversation.push({ databaseId: pull.number * 100 + pull.conversation.length, login: "test-person", ...entry });
	if (body.action === "merge") {
		pull.state = "merged";
		state.merged.add(pull.number);
	}
	if (body.action === "state") pull.state = body.state;
	if (body.action === "comment") say({ kind: "comment", body: body.body });
	if (body.action === "reply") say({ kind: "inline", body: body.body, inReplyTo: body.commentId });
	if (body.action === "resolve-thread") pull.conversation.find((entry) => entry.thread?.id === body.threadId).thread.resolved = body.resolved;
	if (body.action === "rerun") pull.checks[body.target.jobId - 1][1] = "pending";
	if (body.action === "line-comment") say({ kind: "inline", path: body.path, line: body.line, side: body.side, body: body.body });
	if (body.action === "review") {
		pull.reviews.push(["test-person", { APPROVE: "APPROVED", REQUEST_CHANGES: "CHANGES_REQUESTED", COMMENT: "COMMENTED" }[body.event]]);
		if (body.body) say({ kind: "review", reviewState: pull.reviews.at(-1)[1], body: body.body });
		for (const comment of body.comments) say({ kind: "inline", ...comment });
	}
}

function addChat(chat) {
	state.chats.set(chat.id, {
		harnessId: "codex",
		listedModelId: MODELS[0].id,
		createdAt: chat.updatedAt,
		threadNumber: chat.role === "y2" ? null : (state.nextThread = (state.nextThread ?? 1) + 1) - 1,
		itemsRev: 1,
		revision: 1,
		sockets: new Set(),
		timers: [],
		...chat,
	});
}

const publicChat = (chat) => ({
	id: chat.id,
	title: chat.title,
	turnStatus: chat.turnStatus,
	listedModelId: chat.listedModelId,
	harnessId: chat.harnessId,
	updatedAt: chat.updatedAt,
	createdAt: chat.createdAt,
	workspaceId: chat.workspaceId ?? null,
	workingBranch: chat.workingBranch ?? null,
	waitingOn: chat.waitingOn ?? null,
	workingSince: chat.workingSince ?? null,
	threadNumber: chat.threadNumber,
	...(chat.role ? { role: chat.role } : {}),
	...(chat.machineSize ? { machineSize: chat.machineSize } : {}),
});

/** How many items a view carries; older ones are read a page at a time. */
const PAGE = 40;

const sessionView = (chat) => ({
	snapshotAvailable: false,
	workspaceId: null,
	agentSessionId: chat?.id ?? null,
	selectedBranch: chat?.workingBranch ?? null,
	connection: { status: "authenticated" },
	models: chat && !MODELS.some((model) => model.id === chat.listedModelId) ? API_MODELS : state.plans.has("codex") ? MODELS : [],
	listedModelId: chat?.listedModelId ?? (state.plans.has("codex") ? MODELS[0].id : ""),
	blockedListedModelIds: [],
	canSend: state.githubConnected && state.plans.size > 0,
	sendBlockers: [...(state.githubConnected ? [] : ["github"])],
	turnStatus: chat?.turnStatus ?? "idle",
	items: (chat?.items ?? []).slice(-PAGE),
	hasOlderItems: (chat?.items.length ?? 0) > PAGE,
});

// ---- live socket ----

const progressFrame = (chat) => ({
	revision: String(chat.revision),
	progress: {
		sessionId: chat.id,
		items: chat.items.slice(-PAGE),
		hasOlderItems: chat.items.length > PAGE,
		turnStatus: chat.turnStatus,
		window: { itemsRev: String(chat.itemsRev), first: Math.max(0, chat.items.length - PAGE), end: chat.items.length, hidden: [] },
	},
});

/** Applies `change` to the chat's items and tells every viewer with a delta. */
function update(chat, change) {
	const before = chat.items.map((item) => JSON.stringify(item));
	change(chat);
	chat.updatedAt = new Date().toISOString();
	const baseItemsRev = String(chat.itemsRev);
	chat.itemsRev += 1;
	chat.revision += 1;
	const rows = [];
	chat.items.forEach((item, position) => {
		if (before[position] !== JSON.stringify(item)) rows.push({ position, item });
	});
	const frame = JSON.stringify({
		revision: String(chat.revision),
		delta: {
			kind: "delta",
			userId: "user",
			sessionId: chat.id,
			revision: String(chat.revision),
			baseItemsRev,
			window: { itemsRev: String(chat.itemsRev), first: Math.max(0, chat.items.length - PAGE), end: chat.items.length },
			rows,
			queued: [],
			hasOlderItems: chat.items.length > PAGE,
			turnStatus: chat.turnStatus,
		},
	});
	for (const socket of chat.sockets) socket.send(frame);
}

function cancelTurn(chat) {
	for (const timer of chat.timers) clearTimeout(timer);
	chat.timers = [];
}

/** A scripted turn: think, run a command, edit a file, then stream a reply. */
function runTurn(chat, text) {
	if (text.startsWith("Run this project's app")) state.app.running = true;
	cancelTurn(chat);
	const slow = /slow/i.test(text);
	const step = slow ? 1500 : STEP_MS;
	const tag = randomUUID().slice(0, 8);
	const reply = `Done. You said: **${text}**\n\nI ran the checks and they pass.`;
	const words = reply.split(" ");
	const steps = [
		(c) => c.items.push({ kind: "reasoning", id: `r-${tag}`, summaries: ["**Planning the change**"], durationSeconds: 2 }),
		(c) => c.items.push({ kind: "commandExecution", id: `c-${tag}`, command: "pnpm test", cwd: "/repo", status: "inProgress", output: null, exitCode: null }),
		(c) => {
			c.items[c.items.length - 1] = { ...c.items[c.items.length - 1], status: "completed", output: "PASS 12 tests", exitCode: 0 };
		},
		(c) => c.items.push({ kind: "fileChange", id: `f-${tag}`, status: "completed", changes: [{ path: "src/app.ts", change: "update", additions: 3, deletions: 1, preview: "@@ -1,2 +1,4 @@\n-old line\n+new line\n+another\n+third\n context" }] }),
		...[0.3, 0.6, 1].map((part) => (c) => {
			const shown = words.slice(0, Math.ceil(words.length * part)).join(" ");
			const item = { kind: "agentMessage", id: `a-${tag}`, text: shown, ...(part < 1 ? { streaming: true } : {}) };
			const index = c.items.findIndex((existing) => existing.id === item.id);
			if (index < 0) c.items.push(item);
			else c.items[index] = item;
		}),
		(c) => {
			c.turnStatus = "completed";
			c.workingSince = null;
		},
	];
	steps.forEach((apply, index) => {
		chat.timers.push(setTimeout(() => update(chat, apply), step * (index + 1)));
	});
}

// ---- http ----

function readCookie(request) {
	const match = /(?:^|;\s*)(?:__Secure-)?better-auth\.session_token=([^;]+)/.exec(request.headers.cookie ?? "");
	return match && state.sessions.has(match[1]) ? match[1] : null;
}

const send = (response, status, body, headers = {}) => {
	const text = typeof body === "string" ? body : JSON.stringify(body);
	response.writeHead(status, { "content-type": typeof body === "string" ? "text/plain" : "application/json", ...headers });
	response.end(text);
};

async function readBody(request) {
	const chunks = [];
	for await (const chunk of request) chunks.push(chunk);
	return Buffer.concat(chunks).toString("utf8");
}

const base64url = (buffer) => buffer.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");

function olderItems(chat, before) {
	const end = chat.items.findIndex(({ id }) => id === before);
	if (end < 0) return { items: [], hasOlderItems: false, found: false };
	const first = Math.max(0, end - PAGE);
	return { items: chat.items.slice(first, end), hasOlderItems: first > 0, found: true };
}

function pushState(chat, itemId) {
	const card = chat.items.find(({ id }) => id === itemId);
	const notice = chat.items.find((item) => item.pushResult?.requestId === card?.requestId);
	return notice ? { answer: notice.pushResult.answer, detail: notice.pushResult.detail } : { answer: "pending" };
}

function answerPush(chat, itemId, result) {
	const { requestId } = chat.items.find(({ id }) => id === itemId);
	update(chat, (c) => {
		c.items.push({ kind: "notice", id: `push-${requestId}`, message: result.answer === "pushed" ? "Pushed to main" : "Push cancelled", pushResult: { requestId, ...result } });
		c.waitingOn = null;
	});
	return result;
}

function startTurn(chat, text, id = randomUUID()) {
	update(chat, (c) => {
		c.items.push({ kind: "userMessage", id, text });
		c.turnStatus = "running";
		c.waitingOn = null;
		c.workingSince = new Date().toISOString();
	});
	runTurn(chat, text);
}

function callFunction(name, data) {
	const chatFor = () => {
		const chat = state.chats.get(data.sessionId);
		if (!chat) throw new Error("This chat is no longer available.");
		return chat;
	};
	switch (name) {
		case "startIssueChatFn": {
			const chat = { id: randomUUID(), projectId: data.projectId, title: `Issue #${data.number}: ${data.title}`, turnStatus: "idle", items: [], updatedAt: new Date().toISOString() };
			addChat(chat);
			startTurn(state.chats.get(chat.id), `Work on issue #${data.number} "${data.title}"`);
			return { projectId: data.projectId, sessionId: chat.id };
		}
		case "startPullRequestReviewChat": {
			const fix = data.task === "fix";
			const chat = { id: randomUUID(), projectId: data.projectId, title: `${fix ? "Fix" : "Review"} PR #${data.number}`, turnStatus: "idle", items: [], updatedAt: new Date().toISOString() };
			addChat(chat);
			startTurn(state.chats.get(chat.id), `${fix ? "Fix" : "Review"} pull request #${data.number} "${data.title}"`);
			return { projectId: data.projectId, sessionId: chat.id };
		}
		case "readMemoryFn":
			return { available: true, mode: state.memoryMode, files: Object.entries(state.memories).map(([path, content]) => ({ path, content })) };
		case "saveMemoryModeFn":
			state.memoryMode = data.mode;
			return null;
		case "editMemoryFn": {
			if (data.op === "add") {
				const path = data.project ? `projects/${data.project}/notes.md` : "personal/notes.md";
				state.memories[path] = `${state.memories[path] ?? "# Notes\n\n"}- ${data.text.trim()} [${data.always ? "scope: always; " : ""}source: manual; added: 2026-12-30]\n`;
				return { ok: true };
			}
			const lines = state.memories[data.ref.path].split("\n");
			if (!lines[data.ref.line - 1]?.includes(data.ref.text)) return { ok: false, error: "Memory no longer has that line." };
			if (data.op === "delete") lines.splice(data.ref.line - 1, 1);
			else if (data.text) lines[data.ref.line - 1] = lines[data.ref.line - 1].replace(data.ref.text, data.text.trim());
			state.memories[data.ref.path] = lines.join("\n");
			return { ok: true };
		}
		case "localDevicesFn":
			return state.computer
				? { enabled: true, localFirst: true, localOnly: true, devices: [{ id: DEVICE, name: "MacBook", platform: "darwin", online: state.computer.mode !== "off", running: 0, capabilities: { providers: ["claude-code"] }, remoteStarts: state.computer.mode !== "nostarts", remoteReads: true }] }
				: { enabled: false, devices: [] };
		case "listProjectAgentSessions":
			return [...state.chats.values()].filter((chat) => chat.projectId === data.projectId).map(publicChat);
		case "deleteProjectAgentSession":
			cancelTurn(chatFor());
			state.archived.unshift({ chat: chatFor(), archivedAt: new Date().toISOString() });
			state.chats.delete(data.sessionId);
			return { id: data.sessionId };
		case "listArchivedFn":
			return state.archived.map(({ chat, archivedAt }) => ({
				kind: "chat",
				id: chat.id,
				projectId: chat.projectId,
				title: chat.title,
				projectName: state.projects.find(({ id }) => id === chat.projectId)?.name ?? null,
				archivedAt,
			}));
		case "restoreArchivedFn": {
			const at = state.archived.findIndex(({ chat }) => chat.id === data.id);
			if (at < 0) throw new Error("It is no longer in the archive.");
			const [{ chat }] = state.archived.splice(at, 1);
			state.chats.set(chat.id, chat);
			return { id: data.id };
		}
		case "removeSubscriptionAccountFn":
			state.plans.delete(data.provider);
			return callFunction("getSubscriptionAccounts", {});
		case "getCodexSessionDelta": {
			const chat = data.sessionId ? chatFor() : null;
			return { mode: "full", view: sessionView(chat), token: chat ? { rev: chat.revision, count: chat.items.length } : null, queuedCount: 0 };
		}
		case "getOlderSessionItems":
			return olderItems(chatFor(), data.before);
		case "getSessionItemDetail": {
			const item = chatFor().items.find(({ id }) => id === data.itemId);
			return item ? JSON.stringify(item) : null;
		}
		case "readThreadAskFn": {
			const item = state.chats.get(data.threadId)?.items.at(-1);
			if (item?.kind === "userQuestion") return { kind: "question", item };
			return item?.kind === "secretRequest" ? { kind: "secret", item } : null;
		}
		case "answerThreadFn": {
			const chat = state.chats.get(data.threadId);
			if (!chat) return { ok: false, error: "This chat is no longer available." };
			startTurn(chat, data.text);
			return { ok: true };
		}
		case "pushApprovalStatusFn":
			return pushState(chatFor(), data.itemId);
		case "pushApprovedChangeFn":
			return answerPush(chatFor(), data.itemId, { answer: "pushed", detail: "5d6e7f8" });
		case "cancelPushApprovalFn":
			return answerPush(chatFor(), data.itemId, { answer: "cancelled", detail: "" });
		case "saveProjectSecretFn":
			if (!data.name || !data.value) throw new Error("Enter a value.");
			if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(data.name)) throw new Error("Secret names must be uppercase letters, digits, and underscores.");
			state.secrets = state.secrets.filter(({ name, projectId }) => name !== data.name || projectId !== data.projectId);
			state.secrets.push({ id: `s-${data.name}`, projectId: data.projectId, name: data.name, kind: data.kind, hint: `••••${data.value.slice(-4)}`, updatedAt: new Date().toISOString() });
			return state.secrets.filter(({ projectId }) => projectId === data.projectId);
		case "listProjectSecretsFn":
			return state.secrets.filter(({ projectId }) => projectId === data.projectId);
		case "deleteProjectSecretFn":
			state.secrets = state.secrets.filter(({ id }) => id !== data.secretId);
			return state.secrets.filter(({ projectId }) => projectId === data.projectId);
		case "listAccountSecretsFn":
			return state.sharedSecrets;
		case "deleteAccountSecretFn":
			state.sharedSecrets = state.sharedSecrets.filter(({ id }) => id !== data.secretId);
			return state.sharedSecrets;
		case "readNetworkAccessFn":
			return state.network;
		case "saveNetworkAccessFn":
			state.network = data.policy;
			return state.network;
		case "readDefaultBranchPushFn":
			return { allowed: state.directPush };
		case "saveDefaultBranchPushFn":
			state.directPush = data.allowed;
			return { allowed: data.allowed };
		case "saveMachineSizeFn":
			state.projects.find(({ id }) => id === data.projectId).machineSize = data.size;
			return data.size;
		case "sendCodexSessionTask": {
			if (typeof data.text !== "string" || typeof data.modelId !== "string") throw new Error("Write a message first.");
			if (/fail/i.test(data.text)) throw new Error("The model is not available right now.");
			// As production: some refusals are an empty view that says why.
			if (/refuse/i.test(data.text)) return { ...sessionView(null), connection: { status: "failed", message: "A turn is already running." } };
			let chat;
			if (data.createNew || !data.sessionId) {
				const id = randomUUID();
				addChat({ id, projectId: data.projectId, title: data.text.slice(0, 48), turnStatus: "idle", updatedAt: new Date().toISOString(), items: [] });
				chat = state.chats.get(id);
				if (data.machineSize) chat.machineSize = data.machineSize;
			} else {
				chat = chatFor();
			}
			chat.listedModelId = data.modelId;
			chat.lastSend = { harnessId: data.harnessId ?? null, variant: data.variant ?? null, fast: data.fast === true, attachments: Array.isArray(data.attachments) ? data.attachments.length : 0 };
			// Behind a running turn it waits its own.
			if (chat.turnStatus === "running") update(chat, (c) => c.items.push({ kind: "userMessage", id: data.userMessageId, text: data.text, queued: true }));
			else startTurn(chat, data.text, data.userMessageId);
			return sessionView(chat);
		}
		case "resizeThreadMachineFn": {
			const order = ["small", "medium", "large", "extra-large"];
			const chat = chatFor();
			// As production: a machine that exists only grows.
			if (order.indexOf(data.size) < order.indexOf(chat.machineSize ?? "medium")) return { problem: "A thread's machine can only get bigger." };
			update(chat, (c) => { c.machineSize = data.size; });
			return { problem: null };
		}
		case "stopCodexSessionTurn": {
			const chat = chatFor();
			// As production: stopping only asks; the turn ends when its machine has stopped.
			cancelTurn(chat);
			setTimeout(() => update(chat, (c) => {
				c.items = c.items.map((item) => (item.status === "inProgress" ? { ...item, status: "failed" } : item.streaming ? { ...item, streaming: false } : item));
				c.items.push({ kind: "notice", id: `stopped-${randomUUID().slice(0, 8)}`, message: "Stopped", stopped: true });
				c.turnStatus = "idle";
				c.workingSince = null;
			}), 700);
			return sessionView(chat);
		}
		// As production: one already delivered is no error, and stays.
		case "removeQueuedSessionMessage": {
			const chat = chatFor();
			update(chat, (c) => {
				c.items = c.items.filter((item) => !(item.id === data.messageId && item.queued));
			});
			return sessionView(chat);
		}
		case "releaseQueuedSessionMessage": {
			const chat = chatFor();
			// As production: it still waits, until the running step ends and the agent takes it.
			const mark = (change) => update(chat, (c) => {
				c.items = c.items.map((item) => (item.id === data.messageId && item.queued ? { ...item, ...change } : item));
			});
			mark({ released: true });
			setTimeout(() => mark({ queued: false, released: undefined }), 4000);
			return sessionView(chat);
		}
		case "getAgentModelCatalog":
			if (data.provider !== "codex" && data.provider !== "api") throw new Error("Unsupported runtime");
			if (data.provider === "codex") return state.plans.has("codex") ? MODELS : [];
			return state.plans.has("claude") ? API_MODELS : [];
		case "getSubscriptionAccounts":
			return [...state.plans].map((provider, priority) => ({ id: "primary", provider, label: provider, priority, state: "valid", limitedUntil: null, lastUsedAt: null }));
		case "startChatgptSignIn":
			return startLogin("codex", `http://127.0.0.1:${PORT}/__test/approve?plan=codex`, data.fresh === true);
		case "pollCodexLogin":
			return pollLogin("codex");
		case "startXaiSignIn":
			return startLogin("grok", `http://127.0.0.1:${PORT}/__test/approve?plan=grok`);
		case "pollXaiSignIn":
			return pollLogin("grok");
		case "saveClaudeSubscriptionFn":
			if (!String(data.token).startsWith("sk-ant-oat")) return { enabled: true, status: "refused", limitedUntil: null, ySquaredRunner: false, models: [] };
			state.plans.add("claude");
			return { enabled: true, status: "connected", limitedUntil: null, ySquaredRunner: false, models: [] };
		case "getWorkspacePreviews":
			return {
				status: "ready",
				ports: [
					{ port: 5432, loopbackOnly: true, shareUrl: null },
					...(state.app.running ? [{ port: 3000, loopbackOnly: false, shareUrl: state.app.shareUrl }] : []),
				],
			};
		case "openWorkspacePreviewFn":
			return { url: `http://127.0.0.1:${PORT}/__test/app` };
		case "setWorkspacePreviewSharingFn":
			state.app.shareUrl = data.shared ? "https://share.example.test" : null;
			return { shareUrl: state.app.shareUrl };
		// As production: a sleeping machine answers nothing, and is not woken for it.
		case "readWorkspaceChangesFn":
			return state.asleep ? null : [{ path: "tests/checkout.test.ts", change: "update", additions: 2, deletions: 1, preview: DIFF }];
		case "resumeWorkspaceMachineFn":
			return new Promise((done) =>
				setTimeout(() => {
					state.asleep = false;
					done({ ready: true });
				}, 1_500),
			);
		case "listWorkspaceExplorerFn":
			return { root: "/home/user/web", paths: Object.keys(FILES), ...(state.asleep ? { machine: "asleep" } : {}) };
		case "readWorkspacePreviewFn":
			if (state.asleep) return { kind: "unavailable", reason: "Workspace is unavailable." };
			return FILES[data.path] ?? { kind: "unavailable", reason: "Preview unavailable." };
		case "codexSubscriptionUsageFn":
			if (!state.plans.has("codex")) return null;
			return { limits: { rateLimits: { limitId: "codex", primary: { usedPercent: 38, windowDurationMins: 300, resetsAt: Math.floor(Date.now() / 1000) + 7_500 }, secondary: { usedPercent: 91, windowDurationMins: 10_080, resetsAt: Math.floor(Date.now() / 1000) + 260_000 } } } };
		case "claudePlanUsageFn":
			if (!state.plans.has("claude")) return null;
			return { status: "allowed", resetsAt: null, readAt: Date.now(), windows: [{ id: "5h", usedPercent: 12, resetsAt: Date.now() + 9_000_000 }, { id: "7d", usedPercent: 44, resetsAt: Date.now() + 300_000_000 }] };
		case "readPrivacyRegionFn":
			return { strict: state.strict, analyticsOptIn: state.strict, replayConsent: false };
		case "readCloudConsentFn":
			return { answered: state.training !== null };
		case "answerCloudConsentFn":
			state.training ??= data.enabled;
			return { enabled: state.training, policyVersion: data.policyVersion, changedAt: new Date().toISOString() };
		case "readTrainingConsentFn":
			return { enabled: state.training === true, policyVersion: null, changedAt: null };
		case "saveTrainingConsentFn":
			state.training = data.enabled;
			return { enabled: data.enabled, policyVersion: data.policyVersion, changedAt: new Date().toISOString() };
		default:
			return null;
	}
}

const server = createServer(async (request, response) => {
	const url = new URL(request.url, `http://${request.headers.host}`);
	const origin = `http://${request.headers.host}`;
	state.requests.push({ method: request.method, path: url.pathname, origin: request.headers.origin ?? null, agent: request.headers["user-agent"] ?? null });

	// Test controls.
	if (url.pathname === "/__test/setcookie")
		return send(response, 200, { ok: true }, { "set-cookie": `${COOKIE_NAME}=renewed; Path=/; HttpOnly; Max-Age=60` });
	if (url.pathname === "/__test/box") {
		state.box = JSON.parse(url.searchParams.get("is"));
		return send(response, 200, { ok: true });
	}
	if (url.pathname === "/__test/reset") {
		for (const chat of state?.chats.values() ?? []) cancelTurn(chat);
		// An app that signed in stays signed in.
		const sessions = state?.sessions ?? [];
		if (url.searchParams.get("account") === "new") seedNew();
		else seed();
		if (url.searchParams.has("cards")) seedCards();
		state.asleep = url.searchParams.get("machine") === "asleep";
		state.newer = url.searchParams.has("newer");
		state.setupFailed = url.searchParams.get("setup") === "failed";
		state.crash = url.searchParams.get("crash");
		state.appUpdate = pickUpdate(url.searchParams.get("update"));
		state.strict = url.searchParams.get("region") === "strict";
		state.creation = url.searchParams.get("creation") ?? "yes";
		if (url.searchParams.has("computer")) seedComputer(url.searchParams.get("computer"));
		for (const session of sessions) state.sessions.add(session);
		return send(response, 200, { ok: true });
	}
	if (url.pathname === "/__test/state") {
		return send(response, 200, {
			requests: state.requests,
			secrets: state.secrets,
			sharedSecrets: state.sharedSecrets,
			network: state.network,
			directPush: state.directPush,
			setupFailed: state.setupFailed,
			sizes: state.projects.map(({ machineSize }) => machineSize ?? null),
			merged: [...state.merged],
			pulls: state.pulls.map(({ number, state: how, reviews, conversation }) => ({ number, state: how, reviews, said: conversation.map((entry) => entry.body) })),
			issues: state.issues,
			memories: state.memories,
			memoryMode: state.memoryMode,
			deletions: state.deletions,
			phone: state.phone ?? null,
			training: state.training ?? null,
			projects: state.projects.map(({ fullName }) => fullName),
			errors: ERRORS,
			plans: [...state.plans],
			githubConnected: state.githubConnected,
			app: state.app,
			terminal: state.terminal,
			chats: [...state.chats.values()].map((chat) => ({ id: chat.id, title: chat.title, turnStatus: chat.turnStatus, items: chat.items.length, waiting: chat.items.filter((item) => item.queued).length, lastSend: chat.lastSend ?? null, listedModelId: chat.listedModelId, machineSize: chat.machineSize ?? null })),
		});
	}

	// Every running turn ends.
	if (url.pathname === "/__test/finish") {
		for (const chat of state.chats.values()) {
			const running = chat.turnStatus === "running";
			if (!running && !chat.workingSince) continue;
			if (running) cancelTurn(chat);
			update(chat, (c) => {
				if (running) c.turnStatus = "idle";
				c.workingSince = null;
			});
		}
		return send(response, 200, { ok: true });
	}

	// ChatGPT's or xAI's own page, with the code already right.
	if (url.pathname === "/__test/approve") {
		const login = state.logins.get(url.searchParams.get("plan"));
		if (login) login.approved = true;
		return send(response, 200, "<!doctype html><meta name=viewport content='width=device-width'><h1>Code accepted</h1>", { "content-type": "text/html" });
	}
	// The app an agent built, running on its machine.
	// The person at the computer answers its question, or closes and opens it.
	if (url.pathname === "/__test/computer") {
		const { computer } = state;
		if (url.searchParams.has("mode")) computer.mode = url.searchParams.get("mode");
		if (url.searchParams.has("allow")) computer.allowed = url.searchParams.get("allow") === "yes" ? true : url.searchParams.get("allow") === "no" ? false : null;
		if (computer.allowed !== null) for (const done of computer.waiting.splice(0)) done();
		return send(response, 200, { ok: true });
	}
	if (url.pathname === "/__test/app") {
		state.app.opened += 1;
		return send(response, 200, "<!doctype html><meta name=viewport content='width=device-width'><h1>Hello from your app</h1>", { "content-type": "text/html" });
	}
	// GitHub's page for a new permission, approved by opening it.
	if (url.pathname === "/__test/permission") {
		state.creation = "yes";
		return send(response, 200, "<!doctype html><meta name=viewport content='width=device-width'><h1>Permission approved</h1>", { "content-type": "text/html" });
	}
	// A repository the person made on GitHub and lets ytimesy use.
	if (url.pathname === "/__test/made") {
		state.made.push({ installationId: 2, repositoryId: 2000 + state.made.length, fullName: `test-person/${url.searchParams.get("name")}`, defaultBranch: "main", private: true });
		return send(response, 200, { ok: true });
	}
	// GitHub's installation page, which comes back to the app it was opened from.
	if (url.pathname === "/__test/install") {
		state.githubInstalled = true;
		response.writeHead(303, { location: url.searchParams.get("state") === "app" ? "ytimesy://github?installed=1" : "/lost" });
		return response.end();
	}
	// GitHub's page, where the person says yes at once.
	if (url.pathname === "/__test/github") {
		response.writeHead(302, { location: `${origin}/api/github/callback?${new URLSearchParams({ state: url.searchParams.get("state"), code: "github-code" })}` });
		return response.end();
	}
	// As production: the browser's own session plays no part.
	if (url.pathname === "/api/github/callback" && request.method === "GET") {
		response.writeHead(303, { location: `ytimesy://github?${url.searchParams}` });
		return response.end();
	}

	// Browser sign-in: the provider's pages are skipped, the hand-back is real.
	if (url.pathname === "/api/desktop/sign-in") {
		const challenge = url.searchParams.get("challenge");
		const port = Number(url.searchParams.get("port"));
		const app = url.searchParams.get("handBack") === "app";
		if (!/^[A-Za-z0-9_-]{43}$/.test(challenge ?? "") || !(app || (port >= 1024 && port <= 65535))) return send(response, 400, "This sign-in link is not valid");
		const code = base64url(randomBytes(32));
		state.codes.set(code, challenge);
		response.writeHead(302, { location: app ? `ytimesy://sign-in?code=${code}` : `http://127.0.0.1:${port}/ytimesy-sign-in?code=${code}` });
		return response.end();
	}
	if (url.pathname === "/api/auth/desktop/exchange") {
		const code = request.headers["x-ytimesy-desktop-code"];
		const verifier = request.headers["x-ytimesy-desktop-verifier"];
		const challenge = state.codes.get(code);
		state.codes.delete(code);
		const app = request.headers["x-ytimesy-app"] === "1";
		if (!challenge || base64url(createHash("sha256").update(String(verifier)).digest()) !== challenge) {
			if (app) return send(response, 401, { error: "Sign in again" });
			response.writeHead(302, { location: `${origin}/auth/sign-in` });
			return response.end();
		}
		const token = randomUUID();
		state.sessions.add(token);
		if (app) return send(response, 200, { signedIn: true }, { "set-cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` });
		response.writeHead(302, { location: `${origin}/`, "set-cookie": `${COOKIE_NAME}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800` });
		return response.end();
	}

	const session = readCookie(request);
	if (request.method !== "GET" && request.headers.origin !== origin) return send(response, 403, "Cross-origin request blocked.");

	if (url.pathname === "/api/auth/sign-out") {
		if (session) state.sessions.delete(session);
		return send(response, 200, { success: true });
	}
	if (url.pathname.startsWith("/_serverFn/")) {
		const fn = functions.get(url.pathname.slice("/_serverFn/".length));
		if (!fn) return send(response, 404, "Not found");
		if (fn.method !== request.method) return send(response, 405, "Method not allowed");
		// As production answers: a thrown error rides in a 200, as the router's error plugin.
		const thrown = (message) =>
			send(
				response,
				200,
				{ t: 10, i: 0, p: { k: ["result", "error", "context"], v: [{ t: 2, s: 1 }, { t: 25, i: 1, s: { message: { t: 1, s: message.replace(/\\/g, "\\\\").replace(/"/g, '\\"') } }, c: "$TSR/Error" }, { t: 10, i: 2, p: { k: [], v: [] }, o: 0 }] }, o: 0 },
				{ "x-tss-serialized": "true" },
			);
		if (!session) return thrown("Sign in required");
		if (request.headers["x-tsr-serverfn"] !== "true") return send(response, 400, "Not a server function call");
		if (request.method === "POST" && !String(request.headers["content-type"]).startsWith("application/json")) return send(response, 415, "JSON only");
		let result;
		try {
			const payload = request.method === "GET" ? url.searchParams.get("payload") : await readBody(request);
			const { data } = fromJSON(JSON.parse(payload)) ?? {};
			result = await callFunction(fn.name, data ?? {});
		} catch (cause) {
			return thrown(cause instanceof Error ? cause.message : String(cause));
		}
		return send(response, 200, toCrossJSON({ result, error: undefined, context: {} }), { "x-tss-serialized": "true" });
	}
	// Asked and told without a session, as on the real site.
	if (answerUpdate(request, url, response, state.appUpdate)) return;
	if (url.pathname === "/api/version") return send(response, 200, { build: "mock", androidBuild: state.newer ? 999_999 : 1, crash: state.crash });
	if (url.pathname === "/api/client-error") {
		ERRORS.push(JSON.parse(await readBody(request)));
		return send(response, 200, {});
	}
	if (!session) return send(response, 401, { error: "Sign in required" });
	if (url.pathname === "/api/local-live/read" || url.pathname === "/api/local-live/computer") {
		if (request.headers.origin !== origin) return send(response, 403, { error: "origin" });
		return answerAsComputer(url.pathname, JSON.parse(await readBody(request)), response);
	}
	if (url.pathname === "/api/account" && request.method === "DELETE") {
		const { confirmation } = JSON.parse(await readBody(request));
		if (confirmation.trim().toLowerCase() !== "test@example.test") return send(response, 400, "Type the confirmation exactly to delete.");
		// Refused once, as when a running turn cannot be stopped.
		state.deletions += 1;
		if (state.deletions === 1) return send(response, 503, "Your account was not deleted because a running turn could not be stopped. Try again.");
		state.sessions.clear();
		return send(response, 200, { deleted: true });
	}
	if (url.pathname === "/api/account") {
		return send(response, 200, { user: { id: "user", name: "Test Person", email: "test@example.test", image: null }, githubConnected: state.githubConnected });
	}
	if (url.pathname === "/api/github/connect") {
		if (JSON.parse(await readBody(request)).handBack !== "app") return send(response, 400, { error: "Not from the app" });
		const asked = `app.${base64url(randomBytes(32))}`;
		state.githubStates.add(asked);
		return send(response, 200, { url: `${origin}/__test/github?state=${asked}` });
	}
	if (url.pathname === "/api/github/callback") {
		const { state: asked, code } = JSON.parse(await readBody(request));
		if (!state.githubStates.delete(asked) || code !== "github-code") return send(response, 409, { error: "The GitHub connection took too long and expired. Connect GitHub again." });
		state.githubConnected = true;
		return send(response, 200, { connected: true, installUrl: state.githubInstalled ? null : `${origin}/__test/install` });
	}
	if (url.pathname === "/api/github/repositories") {
		if (!state.githubConnected) return send(response, 409, "Connect GitHub to choose repositories.");
		if (request.method === "GET") return send(response, 200, { repositories: state.githubInstalled ? [...REPOSITORIES, ...state.made] : [], installed: state.githubInstalled, installationUrl: state.githubInstalled ? `${origin}/__test/approve` : `${origin}/__test/install`, canCreateRepository: state.creation === "yes", ...(state.creation === "ask" ? { approveCreationUrl: `${origin}/__test/permission` } : {}) });
		if (state.creation !== "yes") return send(response, 409, { error: "ytimesy's GitHub app cannot create repositories. Create it on GitHub, then add it here." });
		const { name } = JSON.parse(await readBody(request));
		if (!/^[A-Za-z0-9_.-]{1,100}$/.test(name)) return send(response, 400, "Repository name is invalid.");
		return send(response, 200, addProject({ installationId: 2, repositoryId: 1000 + state.projects.length, fullName: `test-person/${name}`, defaultBranch: "main" }));
	}
	if (url.pathname === "/api/projects" && request.method === "POST") {
		const asked = JSON.parse(await readBody(request));
		const repository = [...REPOSITORIES, ...state.made].find(({ repositoryId }) => repositoryId === asked.repositoryId);
		if (!repository || repository.defaultBranch !== asked.branch) return send(response, 400, { error: "Invalid request." });
		return send(response, 200, addProject(repository));
	}
	if (url.pathname === "/api/workspaces" || url.pathname === "/api/workspaces/retry") {
		if (request.method === "POST") state.setupFailed = false;
		const at = new Date(Date.now() - 7_200_000).toISOString();
		const failure = { step: "Installing dependencies", command: "pnpm install", exitCode: 1, output: "ERR_PNPM_FETCH_401  GET https://npm.acme.dev/ui: Unauthorized" };
		return send(response, 200, {
			id: "workspace-web", projectId: state.projects[0]?.id, status: state.setupFailed ? "failed" : "ready", errorMessage: null, updatedAt: at,
			build: { id: "build", status: state.setupFailed ? "failed" : "ready", rebuild: false, startedAt: at, completedAt: at, errorMessage: null, failure: state.setupFailed ? failure : null },
			setup: null,
		});
	}
	// What the box on an iPhone's Lock Screen shows.
	if (url.pathname === "/api/phone/agents")
		return send(response, 200, { box: state.box ?? null });
	if (url.pathname === "/api/phone/notifications" && request.method === "PUT") {
		state.phone = JSON.parse(await readBody(request));
		return send(response, 200, { registered: true });
	}
	if (url.pathname === "/api/projects") return send(response, 200, state.projects);
	if (url.pathname === "/api/github/pull-requests") {
		const mine = url.searchParams.get("repositoryId") === "1";
		return send(response, 200, {
			pullRequests: mine
				? [{ number: 128, url: "https://github.com/acme/web/pull/128", head: "fix/flaky-checkout", draft: false, state: "open", merged: false, mergeable: true, mergeableState: "clean", checks: { passed: 4, failed: 0, pending: 0 } }]
				: [],
		});
	}
	if (url.pathname === "/api/github/issue") {
		const body = request.method === "POST" ? JSON.parse(await readBody(request)) : null;
		const number = Number(body?.number ?? url.searchParams.get("number"));
		const mine = String(body?.repositoryId ?? url.searchParams.get("repositoryId")) === "1";
		if (body?.action === "create") {
			const made = { number: 141, title: body.title, labels: [], body: body.body, waiting: false, closed: null, comments: [] };
			state.issues.unshift(made);
			return send(response, 200, issueDetail(made));
		}
		const wanted = url.searchParams.get("state") ?? "open";
		if (!number) return send(response, 200, { issues: mine ? state.issues.map(listedIssue).filter((issue) => wanted === "all" || issue.state === wanted) : [] });
		const issue = state.issues.find((entry) => entry.number === number);
		if (!mine || !issue) return send(response, 404, { error: "Issue not found" });
		if (body?.action === "comment") issue.comments.push({ login: "test-person", body: body.body });
		if (body?.action === "state") issue.closed = body.state === "closed" ? body.reason : null;
		return send(response, 200, issueDetail(issue));
	}
	if (url.pathname === "/api/github/pull-request") {
		const body = request.method === "POST" ? JSON.parse(await readBody(request)) : null;
		const number = Number(body?.number ?? url.searchParams.get("number"));
		const mine = String(body?.repositoryId ?? url.searchParams.get("repositoryId")) === "1";
		if (!number) return send(response, 200, { pullRequests: mine ? state.pulls.filter((pull) => pull.state === (url.searchParams.get("state") ?? "open")).map(listedPull) : [] });
		const pull = state.pulls.find((entry) => entry.number === number);
		if (!mine || !pull) return send(response, 404, { error: "Pull request not found" });
		if (body?.action === "merge") {
			if (body.headSha !== "5d6e7f8") return send(response, 409, { error: "The pull request changed. Read it again." });
		}
		if (body) changePull(pull, body);
		return send(response, 200, pullDetail(pull));
	}
	return send(response, 404, { error: "Not found" });
});

const sockets = new WebSocketServer({ noServer: true });
/** A shell that knows `echo`: it draws what is typed and answers on Enter. */
function shell(ws, url) {
	const prompt = "\x1b[32muser@ytimesy\x1b[0m:~/web$ ";
	const say = (text) => ws.send(Buffer.from(text));
	let line = "";
	state.terminal = { size: [Number(url.searchParams.get("cols")), Number(url.searchParams.get("rows"))], ran: state.terminal?.ran ?? [] };
	say(prompt);
	ws.on("message", (data, binary) => {
		const text = String(data);
		if (!binary && text.startsWith("{")) {
			const { cols, rows } = JSON.parse(text);
			state.terminal.size = [cols, rows];
			return;
		}
		for (const key of text) {
			if (key === "\r") {
				state.terminal.ran.push(line);
				say(`\r\n${line.startsWith("echo ") ? `${line.slice(5)}\r\n` : ""}${prompt}`);
				line = "";
			} else if (key === "\x7f") {
				if (line) say("\b \b");
				line = line.slice(0, -1);
			} else if (key === "\x03") {
				state.terminal.ran.push("^C");
				say(`^C\r\n${prompt}`);
				line = "";
			} else if (key >= " ") {
				line += key;
				say(key);
			}
		}
	});
}

server.on("upgrade", (request, socket, head) => {
	const url = new URL(request.url, `http://${request.headers.host}`);
	const refuse = (status) => {
		socket.write(`HTTP/1.1 ${status} Refused\r\n\r\n`);
		socket.destroy();
	};
	if (url.pathname !== "/api/agent/live" && url.pathname !== "/api/terminal") return refuse(404);
	if (request.headers.origin !== `http://${request.headers.host}`) return refuse(403);
	if (!readCookie(request)) return refuse(401);
	const chat = state.chats.get(url.searchParams.get("sessionId"));
	if (!chat || chat.projectId !== url.searchParams.get("projectId")) return refuse(404);
	if (url.pathname === "/api/terminal")
		return sockets.handleUpgrade(request, socket, head, (ws) => shell(ws, url));
	sockets.handleUpgrade(request, socket, head, (ws) => {
		chat.sockets.add(ws);
		ws.send(JSON.stringify(progressFrame(chat)));
		ws.on("message", (message) => {
			if (String(message) === "ping") ws.send("pong");
		});
		ws.on("close", () => chat.sockets.delete(ws));
	});
});

seed();
server.listen(PORT, "127.0.0.1", () => console.log(`mock ytimesy server on http://127.0.0.1:${PORT}`));
