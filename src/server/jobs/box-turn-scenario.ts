import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import {
	type MessageAttachment,
	withAttachmentNote,
} from "../../domain/message-attachment";
import type { VmEnsureResponse } from "../../domain/turn-box-vm-protocol";
import { withoutDiskReserve } from "../../domain/workspace-disk";
import type { GuestExec } from "../claude-box-tools/identity-machines";
import { fakeEdge } from "../edge/turn-box-fake-edge";
import { runTurnRunnerBox } from "./box-runner";
import { TurnBoxEdgeClient } from "./turn-box-client";
import { boxWorkspaceMachines } from "./turn-box-vm-machines";

/** Tests only: a whole turn on a box (what is real and what is played: box-turn-e2e.test.ts). */
export const CLEAN_ENV = {
	YTIMESY_EDGE_URL: "https://edge.test",
	YTIMESY_BOX_IDENTITY: "ytbi1.x.y",
	YTIMESY_MODEL_EXECUTION_TARGET: "durable-object",
	TURN_BOX_EDGE_PUBLIC_KEY: "public",
	PATH: "/usr/bin",
	HOME: "/home/box",
};
export const SECRET_NAME =
	/DATABASE|_API_KEY|FREESTYLE|TOKEN_VAULT|PRIVATE_KEY|_SECRET/i;
export const PACKET = JSON.stringify({
	scope: "",
	revision: null,
	nestedInstructionFiles: [],
	nestedInstructionFilesTruncated: false,
	instructions: [],
	referencedDocuments: [],
	configuration: [],
	documentLimitReached: false,
	skills: [],
	skillLimitReached: false,
	scopeFiles: [],
	scopeFilesTruncated: false,
	scopeFilesUnavailable: false,
	unreadableFiles: [],
});

export type ModelStep =
	| { text: string }
	/** An answer written word by word, one every 100 ms, until the caller hangs up. */
	| { words: number }
	| { tool: string; input: Record<string, unknown> };
export const sse = (step: ModelStep) => {
	const chunk = (delta: unknown, finish: string | null, usage?: unknown) =>
		`data: ${JSON.stringify({
			id: "c",
			object: "chat.completion.chunk",
			created: 1,
			model: "m1",
			choices: [{ index: 0, delta, finish_reason: finish }],
			...(usage ? { usage } : {}),
		})}\n\n`;
	const usage = { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 };
	if ("words" in step) {
		let timer: ReturnType<typeof setTimeout>;
		const bytes = new TextEncoder();
		return new Response(
			new ReadableStream({
				start(controller) {
					let word = 0;
					const next = () => {
						if (word++ < step.words) {
							controller.enqueue(
								bytes.encode(
									chunk({ role: "assistant", content: `w${word} ` }, null),
								),
							);
							timer = setTimeout(next, 100);
							return;
						}
						controller.enqueue(
							bytes.encode(`${chunk({}, "stop", usage)}data: [DONE]\n\n`),
						);
						controller.close();
					};
					next();
				},
				cancel() {
					clearTimeout(timer);
				},
			}),
			{ headers: { "content-type": "text/event-stream" } },
		);
	}
	const body =
		"text" in step
			? chunk({ role: "assistant", content: step.text }, null) +
				chunk({}, "stop", usage)
			: chunk(
					{
						role: "assistant",
						content: null,
						tool_calls: [
							{
								index: 0,
								id: "call_1",
								type: "function",
								function: {
									name: step.tool,
									arguments: JSON.stringify(step.input),
								},
							},
						],
					},
					null,
				) + chunk({}, "tool_calls", usage);
	return new Response(`${body}data: [DONE]\n\n`, {
		headers: { "content-type": "text/event-stream" },
	});
};

/** Each fake machine's own tmux server, by its directory: one shared server keeps the first machine's HOME. */
const tmuxFolders = new Map<string, string>();
function tmuxFolder(machine: string) {
	const folder = tmuxFolders.get(machine) ?? mkdtempSync("/tmp/ytb-");
	tmuxFolders.set(machine, folder);
	return folder;
}

/** Ends every fake machine's tmux server; a test file that uses `shell` calls it last. */
export function stopFakeMachines() {
	for (const folder of tmuxFolders.values()) {
		spawnSync("tmux", ["-L", "ytimesy-api", "kill-server"], {
			env: { ...process.env, TMUX_TMPDIR: folder },
		});
		rmSync(folder, { recursive: true, force: true });
	}
	tmuxFolders.clear();
}

export async function scenario(input: {
	model: ModelStep[];
	stuckSocket?: boolean;
	/** Called when the n-th (1-based) model request reaches the upstream; an answer it returns replaces the model's. */
	onModel?: (n: number, edge: Awaited<ReturnType<typeof fakeEdge>>) => unknown;
	env?: Record<string, string>;
	commit?: { notice?: string; publish: boolean } | null;
	/** A real local shell as the VM: commands run with bash in this directory (its repo/). */
	shell?: string;
	/** Files the person attached to the turn's message. */
	attachments?: readonly unknown[];
	/** Answers of the chat's inbox, read by the box as it starts a step. */
	inbox?: () => unknown[];
}) {
	const edge = await fakeEdge();
	edge.row.messages = [
		{
			role: "user",
			content: withAttachmentNote(
				"add a file",
				input.attachments as MessageAttachment[] | undefined,
			),
		},
	];
	edge.row.items_from = "m1";
	edge.row.items = [
		{
			kind: "userMessage",
			id: "m1",
			text: "add a file",
			...(input.attachments ? { attachments: input.attachments } : {}),
		} as never,
	];
	edge.row.connection_id = "c1";
	edge.row.model_id = "m1";
	edge.queue.push({ ...edge.row });
	const requests: string[] = [];
	const finalizes: unknown[] = [];
	const finalize = edge.ops.finalize;
	edge.ops.finalize = async (turn, body) => {
		finalizes.push(body);
		return finalize(turn, body);
	};
	let modelCalls = 0;
	const modelBodies: string[] = [];
	(edge.deps as { upstream: unknown }).upstream = async (
		target: unknown,
		init?: RequestInit,
	) => {
		modelCalls += 1;
		if (target instanceof Request)
			modelBodies.push(await target.clone().text());
		else if (init?.body !== undefined && init.body !== null)
			modelBodies.push(await new Response(init.body).text());
		const instead = input.onModel?.(modelCalls, edge);
		if (instead instanceof Response) return instead;
		const step = input.model[Math.min(modelCalls, input.model.length) - 1];
		return sse(step as ModelStep);
	};
	const owner = {
		id: edge.row.session_id,
		userId: edge.row.user_id,
		projectId: "p1",
		workspaceId: "w1",
		harness: "api",
		providerRef: "vm-1",
		parentSessionId: null,
		title: "t",
		briefing: null,
		items: [],
		listedModelId: null,
		turnStatus: "running",
		status: "ready",
		taskPrompt: null,
		taskState: null,
		taskPlacement: null,
		taskAccess: null,
		taskSummary: null,
		taskReviewState: null,
		taskBranch: null,
		createdAt: "",
		updatedAt: "",
	};
	const defaults: Record<string, unknown> = {
		sessionAncestors: [],
		importedSessions: [],
		lifecycleContinuations: [],
		pluginSkillIndex: [],
		otherRunningTurnOnMachine: false,
		isDevEvalUser: false,
		peerInboxRead: [],
		projectSecretNames: { names: [] },
		sessionMetadata: owner,
		modelConnection: {
			id: "c1",
			provider: "compatible",
			label: "x",
			baseUrl: "https://llm.test/v1",
			models: [{ id: "m1", label: "m1" }],
			revision: "rev-1",
		},
		commitTurn: input.commit === undefined ? { publish: false } : input.commit,
		mcpListing: { catalog: [], purposes: {}, unavailable: [] },
	};
	const ports = edge.state.ports as Record<string, unknown>;
	const portArgs: { op: string; args: unknown }[] = [];
	for (const op of [
		...Object.keys(defaults),
		"projectYMode",
		"conversationPointCodeRef",
		"verificationBaseline",
		"preparedCheckoutDirectory",
		"projectDerivedValue",
		"sessionDerivedValue",
		"pluginSkillBody",
		"harnessVariant",
		"savePreparedCheckoutDirectory",
		"saveSessionDerivedValue",
		"archiveContext",
		"releaseHeldTaskEvents",
		"analytics",
		"userHubNote",
		"crewWaiting",
		"writeSecretsToVm",
		"writeAttachmentsToVm",
		"ensureCodePoint",
	])
		ports[op] = async (args: unknown) => {
			portArgs.push({ op, args });
			if (op === "peerInboxRead" && input.inbox) return input.inbox();
			return defaults[op] ?? null;
		};

	const vmWorld = {
		ensures: 0,
		releases: 0,
		commands: [] as string[],
		tokens: new Set<string>(),
	};
	const vmEdge = {
		ensure: async (): Promise<VmEnsureResponse> => {
			vmWorld.ensures += 1;
			return {
				vm: "vm-1",
				grant:
					vmWorld.ensures === 1
						? { token: "scoped-token", linuxUser: "ubuntu", redactOnVm: false }
						: null,
			};
		},
		pause: async () => "skipped" as const,
		op: async () => ({}),
		release: async () => {
			vmWorld.releases += 1;
		},
	};
	const guest =
		(grant: { token: string }): GuestExec =>
		async (options) => {
			vmWorld.tokens.add(grant.token);
			vmWorld.commands.push(options.command.slice(0, 200));
			const command = options.command;
			if (input.shell) {
				if (command.includes("ytimesy-project-cwd"))
					return { stdout: `${input.shell}/repo`, stderr: "", statusCode: 0 };
				const ran = spawnSync("bash", ["-c", command], {
					...(options.stdin
						? { input: Buffer.from(options.stdin, "base64") }
						: {}),
					cwd: `${input.shell}/repo`,
					env: {
						// Its own sudo refuses: the VM's setup (linking commands
						// into /usr/local/bin, installing packages) must never
						// reach the machine running the tests.
						PATH: `${input.shell}/shim:${process.env.PATH ?? "/usr/bin:/bin"}`,
						HOME: `${input.shell}/home`,
						// Commands run in tmux, whose socket path must be short.
						TMUX_TMPDIR: tmuxFolder(input.shell),
					},
					encoding: "utf8",
					timeout: 30_000,
				});
				return {
					stdout: ran.stdout ?? "",
					stderr: ran.stderr ?? "",
					statusCode: ran.status ?? 1,
				};
			}
			if (command.includes("ytimesy-project-cwd"))
				return { stdout: "/home/ubuntu/repo", stderr: "", statusCode: 0 };
			// A reader helper's commands run wrapped (as the reader user, base64).
			if (
				withoutDiskReserve(command).startsWith("python3 -c") ||
				command.includes(
					Buffer.from("python3 -c").toString("base64").slice(0, 12),
				)
			)
				return { stdout: PACKET, stderr: "", statusCode: 0 };
			return { stdout: "ok\n", stderr: "", statusCode: 0 };
		};

	const counted = (async (target: RequestInfo | URL, init?: RequestInit) => {
		let next = init;
		if (typeof next?.body === "string") {
			// A real fetch computes it; the in-process routes need it for the model proxy.
			const headers = new Headers(next.headers);
			headers.set(
				"content-length",
				String(new TextEncoder().encode(next.body).length),
			);
			next = { ...next, headers };
		}
		const path = new URL(String(target)).pathname;
		let label = path.replace("/box/v1/", "");
		if (path.endsWith("/port") && typeof next?.body === "string")
			label = `port:${(JSON.parse(next.body) as { op: string }).op}`;
		requests.push(label);
		return edge.fetchEdge(target, next);
	}) as typeof fetch;
	const client = new TurnBoxEdgeClient({
		edgeUrl: "https://edge.test",
		identity: edge.identity,
		fetch: counted,
		now: () => edge.state.now,
		socket: async () => {
			if (input.stuckSocket) return new Promise(() => {});
			throw new Error("no socket in this test");
		},
	});

	// A clean environment, watched: no secret-shaped variable may be read.
	const reads: string[] = [];
	const env = new Proxy(
		{ ...CLEAN_ENV, ...(input.env ?? {}) } as Record<string, string>,
		{
			get(target, key) {
				if (typeof key === "string" && SECRET_NAME.test(key)) reads.push(key);
				return target[key as string];
			},
		},
	);
	const realEnv = process.env;
	const watched = new Proxy(realEnv, {
		get(target, key) {
			if (typeof key === "string" && SECRET_NAME.test(key)) reads.push(key);
			return target[key as string];
		},
	});

	const run = async () => {
		process.env = watched;
		try {
			const box = await runTurnRunnerBox({
				env,
				client,
				machinesFor: () =>
					boxWorkspaceMachines({ edge: vmEdge, guest, now: () => Date.now() }),
				signalHandlers: false,
			});
			await box.dispatcher.drain();
		} finally {
			process.env = realEnv;
		}
	};
	return {
		edge,
		run,
		requests,
		finalizes,
		vmWorld,
		reads,
		modelCalls: () => modelCalls,
		modelBodies,
		owner,
		portArgs,
	};
}
