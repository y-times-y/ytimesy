import { X } from "lucide-react";
import type { PreparedImportView } from "#/domain/agent-sessions-view";
import { LOCAL_AGENT_NAMES } from "#/domain/local-import-view";
import { LocalAgentMark } from "./local-agent-mark";
import "./continuing-chip.css";

/** The draft continues a coding agent's session: its history joins the chat with the first message. */
export function ContinuingChip({
	prepared,
	onClear,
}: {
	readonly prepared: PreparedImportView;
	readonly onClear: () => void;
}) {
	const name = LOCAL_AGENT_NAMES[prepared.agent];
	return (
		<div
			className="continuing-chip"
			title={`The next message continues this ${name} session in this chat. Its history stays on this computer.`}
		>
			<LocalAgentMark agent={prepared.agent} size={14} />
			<span className="continuing-chip-text">
				{prepared.title ?? `${name} session`} · {prepared.messages} messages
				{prepared.folderNote ? ` · ${prepared.folderNote}` : ""}
			</span>
			<button type="button" onClick={onClear} aria-label="Do not continue it">
				<X size={12} aria-hidden="true" />
			</button>
		</div>
	);
}
