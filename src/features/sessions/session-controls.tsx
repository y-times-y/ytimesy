import { Paperclip } from "lucide-react";
import { type ReactNode, useRef } from "react";
import type { AgentProviderId } from "#/domain/agent-provider";
import { ModComposerActions, ModStatusItems } from "../mods/mod-host";
import { ModComposerMenu } from "../mods/mod-small-slots";
import type { LocalPickerModel } from "./harness-picker";
import { HarnessPicker } from "./harness-picker";
import type { ComposerSpeed, SessionModel } from "./model-capabilities";

interface SessionControlsProps {
	/** Models this computer runs (the desktop app): the picker's "This computer". */
	localModels?: readonly LocalPickerModel[];
	localName?: string;
	localComputerName?: string;
	/** The chat runs on a computer: the picker lists only its models. */
	localOnly?: boolean;
	/** The computer is online (the picker footer's dot). */
	localOnline?: boolean;
	/** Opens Settings to this computer's API keys (only when it is this one). */
	onAddLocalKey?: () => void;
	contextIndicator?: ReactNode;
	/** The thread's machine size, beside the model. */
	machine?: ReactNode;
	connectionContent?: ReactNode;
	harnessId: AgentProviderId;
	onHarnessIdChange: (id: AgentProviderId) => void;
	models: readonly SessionModel[];
	modelId: string;
	onModelIdChange: (id: string) => void;
	onAttachFiles: (files: File[]) => void;
	listedModelId?: string;
	reasoningId: string;
	onReasoningIdChange: (id: string) => void;
	speed: ComposerSpeed;
	onSpeedChange: (speed: ComposerSpeed, forModelId?: string) => void;
	alternateContext: boolean;
	onAlternateContextChange: (alternate: boolean) => void;
	onConnect: () => void;
	catalogStatus: "loading" | "error" | "ready";
	providerConnected: boolean;
	/** Y²: the picker leaves the Claude subscription out. */
	withoutClaudeCode?: boolean;
	/** The saved chat (for pinning one of several plan accounts). */
	agentSessionId?: string | null;
}

export function SessionControls({
	contextIndicator,
	machine,
	connectionContent,
	harnessId,
	onHarnessIdChange,
	models,
	modelId,
	onModelIdChange,
	onAttachFiles,
	listedModelId = "",
	reasoningId,
	onReasoningIdChange,
	speed,
	onSpeedChange,
	alternateContext,
	onAlternateContextChange,
	onConnect,
	catalogStatus,
	providerConnected,
	withoutClaudeCode,
	localModels,
	localName,
	localComputerName,
	localOnly,
	localOnline,
	onAddLocalKey,
	agentSessionId,
}: SessionControlsProps) {
	const fileInput = useRef<HTMLInputElement>(null);
	const model = models.find((candidate) => candidate.id === modelId);
	const selectedModelId =
		model?.id ??
		models.find((candidate) => candidate.id === listedModelId)?.id ??
		"";
	return (
		<div className="session-controls" data-control="composer-controls">
			<input
				ref={fileInput}
				type="file"
				multiple
				hidden
				onChange={(event) => {
					onAttachFiles(Array.from(event.currentTarget.files ?? []));
					event.currentTarget.value = "";
				}}
			/>
			<button
				type="button"
				className="composer-control attachment-control"
				data-control="attach"
				aria-label="Attach files"
				title="Attach files"
				onClick={() => fileInput.current?.click()}
			>
				<Paperclip className="size-4" />
			</button>
			<ModComposerActions />
			<ModComposerMenu />
			<div className="composer-model-controls" data-control="model-controls">
				<HarnessPicker
					connectionContent={connectionContent}
					harnessId={harnessId}
					models={models}
					modelId={selectedModelId}
					modelsEnabled={models.length > 0 || harnessId !== "codex"}
					onConnect={onConnect}
					catalogStatus={catalogStatus}
					providerConnected={providerConnected}
					withoutClaudeCode={withoutClaudeCode}
					localModels={localModels}
					localName={localName}
					localComputerName={localComputerName}
					localOnly={localOnly}
					localOnline={localOnline}
					onAddLocalKey={onAddLocalKey}
					agentSessionId={agentSessionId}
					reasoningId={reasoningId}
					onReasoningIdChange={onReasoningIdChange}
					speed={speed}
					onSpeedChange={onSpeedChange}
					alternateContext={alternateContext}
					onAlternateContextChange={onAlternateContextChange}
					onModelIdChange={(id) => {
						onModelIdChange(id);
						onReasoningIdChange("");
						onSpeedChange("");
						onAlternateContextChange(false);
					}}
					onHarnessIdChange={(id) => {
						onHarnessIdChange(id);
						onModelIdChange("");
						onReasoningIdChange("");
						onSpeedChange("");
						onAlternateContextChange(false);
					}}
				/>
				{machine}
				<ModStatusItems />
				{contextIndicator}
			</div>
		</div>
	);
}
