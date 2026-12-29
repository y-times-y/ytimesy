import { LoaderCircle, Mic } from "lucide-react";
import type { DictationState } from "./use-dictation";
import "./dictation.css";

function labelFor(state: DictationState): string {
	switch (state.kind) {
		case "off":
			return "Dictate";
		case "preparing":
			return "Cancel dictation";
		case "listening":
			return "Stop dictating";
		case "finishing":
			return "Finishing";
	}
}

function titleFor(state: DictationState): string {
	if (state.kind === "preparing" && state.percent !== null)
		return `Getting dictation ready, ${state.percent}% (once)`;
	return labelFor(state);
}

export function DictationButton({
	state,
	onToggle,
}: {
	readonly state: DictationState;
	readonly onToggle: () => void;
}) {
	const waiting = state.kind === "preparing" || state.kind === "finishing";
	return (
		<button
			type="button"
			className="composer-control dictation-control"
			data-control="dictate"
			data-state={state.kind}
			aria-label={labelFor(state)}
			aria-pressed={state.kind === "listening"}
			title={titleFor(state)}
			disabled={state.kind === "finishing"}
			// The caret stays where the words go.
			onMouseDown={(event) => event.preventDefault()}
			onClick={onToggle}
		>
			{waiting ? (
				<LoaderCircle className="size-4 animate-spin" />
			) : (
				<Mic className="size-4" />
			)}
		</button>
	);
}
