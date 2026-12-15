import { jsonSchema, type ToolSet, tool } from "ai";
import { z } from "zod";
import { reportTaskBlockedDefinition } from "#/domain/agent-task-definitions";
import { WorkspaceId } from "#/domain/ids";
import { knowledgeForTask } from "#/domain/project-knowledge";
import {
	cachedSourceEvidence,
	sourceEvidenceMatches,
} from "#/domain/project-source-evidence";
import { isSideChat } from "#/domain/side-chat";
import type { AgentSessionRecord } from "../adapters/agent-sessions";
import { saveAgentTaskBlockedEvent } from "../adapters/agent-task-events";
import { enqueueAgentTaskEvent } from "../jobs/queue";
import { agentContextArchiveTools } from "./agent-context-archive-tools";
import { agentOutputArtifacts } from "./agent-output-artifacts";
import type { AgentToolWorkspace } from "./agent-tool-workspace";
import { apiAgentBrowserTools } from "./api-agent-browser-tools";
import { apiAgentCommandTools } from "./api-agent-command-tools";
import { apiAgentFileTools } from "./api-agent-file-tools";
import { apiAgentLanguageTools } from "./api-agent-language-tools";
import { apiAgentSearchTools } from "./api-agent-search-tools";
import { batchedAgentReads } from "./batched-agent-reads";
import { deliverableCheckTools } from "./deliverable-check";
import { journaledToolOperation } from "./journaled-tool-operation";
import {
	computerUseRequestTools,
	localComputerTools,
} from "./local-computer-tools";
import { loadCloudProjectMemoryDocument } from "./project-knowledge";
import { projectMemoryTools } from "./project-memory-tools";
import { inspectProjectSourceEvidence } from "./project-source-evidence";
import { repositoryGuidanceTool } from "./repository-guidance";
import { scopedToolExecution } from "./tool-execution-identity";
import type { WorkspaceMachines } from "./workspace-machines";

export function apiAgentTools(
	input: {
		machines: WorkspaceMachines;
		session: AgentSessionRecord;
		turnId: string;
		toolCallPrefix?: string;
		nativePatch?: boolean;
		freeformPatch?: boolean;
		signal: AbortSignal;
		/** A builder-direct root chat edits its own workspace. */
		writable?: boolean;
		/**
		 * Commands run as the reader Linux user (reader-workspace-machines.ts),
		 * which the operating system keeps from writing the checkout, so a
		 * read-only session still gets the command runner.
		 */
		readerCommands?: boolean;
		/** Latest epoch ms a command wait may end (step budget or turn deadline minus a margin). */
		waitDeadlineAt?: number;
		/**
		 * The checkout alone, for the repository guidance read (it reads only
		 * the repository), when the workspace also waits for files outside it.
		 */
		repositoryWorkspace?: () => Promise<AgentToolWorkspace>;
	} & ({ cwd: string } | { workspace: () => Promise<AgentToolWorkspace> }),
): ToolSet {
	const { machines, session, signal } = input;
	const executionIdentity = scopedToolExecution();
	// Only a writer subagent's own fork is writable here; the root builder's
	// writes come from its shell surface (input.writable).
	const readOnly =
		!input.writable &&
		(!session.parentSessionId || session.agentRole !== "writer");
	const workspace = async (): Promise<AgentToolWorkspace> => {
		signal.throwIfAborted();
		if ("workspace" in input) return input.workspace();
		if (!session.providerRef) throw new Error("Task workspace is unavailable.");
		return { machines, vm: WorkspaceId(session.providerRef), cwd: input.cwd };
	};
	const output = agentOutputArtifacts({
		workspace,
		sessionId: session.id,
		signal,
	});
	const once = (id: string, run: () => Promise<unknown>) =>
		journaledToolOperation(
			{
				sessionId: session.id,
				requestId: `${input.turnId}:${input.toolCallPrefix ?? ""}${id}`,
				fingerprint: executionIdentity.fingerprint(),
				signal,
			},
			run,
		);
	const tools: ToolSet = {
		...projectMemoryTools({ session, workspace, once }),
		inspect_project_evidence: tool({
			description:
				"Validate cached project discovery packets against this checkout's revision, cleanliness and exact tracked-file hashes. sources_current means only source freshness, not semantic correctness or verified tests. Stale or missing evidence requires investigation; never infer current implementation from old Markdown alone.",
			inputSchema: z.object({ task: z.string().min(1).max(2000) }),
			execute: async ({ task }) => {
				const document = await loadCloudProjectMemoryDocument(session);
				const packets = cachedSourceEvidence(
					knowledgeForTask(document, task, true),
				);
				if (!packets.length) return { available: false, entries: [] };
				const checkout = await workspace();
				return {
					available: true,
					entries: await Promise.all(
						packets.map(async (packet) => {
							const current = await inspectProjectSourceEvidence(
								checkout,
								packet.evidence.sources.map((source) => source.path),
							);
							return {
								key: packet.key,
								status: sourceEvidenceMatches(packet.evidence, current)
									? "sources_current"
									: "stale_or_unverifiable",
								current,
							};
						}),
					),
				};
			},
		}),
		read_repository_guidance: repositoryGuidanceTool({
			workspace: input.repositoryWorkspace
				? async () => {
						signal.throwIfAborted();
						return (input.repositoryWorkspace as typeof workspace)();
					}
				: workspace,
			signal,
		}),
		...apiAgentSearchTools({ workspace, signal, output }),
		...agentContextArchiveTools({
			userId: session.userId,
			sessionId: session.id,
			signal,
		}),
	};
	// A subagent asks its parent for a missing decision; the parent is woken.
	// A side chat answers the user itself and does not wake Main.
	if (session.parentSessionId && !isSideChat(session))
		tools[reportTaskBlockedDefinition.name] = tool({
			description: reportTaskBlockedDefinition.description,
			inputSchema: jsonSchema<{ question?: unknown }>(
				JSON.parse(JSON.stringify(reportTaskBlockedDefinition.inputSchema)),
			),
			execute: (args, options) =>
				once(options.toolCallId, async () => {
					const question =
						typeof args.question === "string" ? args.question.trim() : "";
					const eventId = await saveAgentTaskBlockedEvent({
						sessionId: session.id,
						question,
					});
					if (eventId) await enqueueAgentTaskEvent(eventId).catch(() => null);
					return { taskId: session.id, status: "waiting" };
				}),
		});
	Object.assign(
		tools,
		apiAgentFileTools({
			workspace,
			readOnly,
			nativePatch: input.nativePatch,
			freeformPatch: input.freeformPatch,
			output,
			signal,
			once,
		}),
	);
	tools.read_tool_output = output.readTool;
	Object.assign(tools, apiAgentLanguageTools({ workspace, signal }));
	Object.assign(
		tools,
		apiAgentCommandTools({
			workspace,
			output,
			turnId: input.turnId,
			sessionId: session.id,
			userId: session.userId,
			readOnly: readOnly && !input.readerCommands,
			signal,
			once,
			waitDeadlineAt: input.waitDeadlineAt,
		}),
	);
	Object.assign(
		tools,
		apiAgentBrowserTools({
			workspace,
			readOnly,
			...(machines.browser ? { localBrowser: machines.browser } : {}),
			sessionId: session.id,
			executeCommand: tools.execute_command?.execute,
			signal,
			once,
		}),
	);
	// Opt-in computer use on a Mac: not for a reader subagent.
	if (machines.computer && !readOnly)
		Object.assign(
			tools,
			localComputerTools({ computer: machines.computer, signal, once }),
		);
	// The switch is off on a Mac that has it: only the way to ask for it.
	else if (machines.computerOff && !readOnly)
		Object.assign(tools, computerUseRequestTools());
	if (!readOnly)
		Object.assign(tools, deliverableCheckTools(tools.execute_command?.execute));
	tools.batch_read = batchedAgentReads(executionIdentity.wrap(tools), signal);
	return executionIdentity.wrap(tools);
}
