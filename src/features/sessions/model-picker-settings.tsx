import { Layers, Zap } from "lucide-react";
import { MenuSelect } from "#/components/ui/menu-select";
import { contextWindowLabel } from "#/domain/context-window-option";
import type { ComposerSpeed, SessionModel } from "./model-capabilities";

const SPEED_LABELS = { fast: "Fast", ultrafast: "Ultrafast" } as const;

function speedLabel(speed: SessionModel["speeds"][number], long = true) {
	if (!speed.priceMultiple) return SPEED_LABELS[speed.id];
	return `${SPEED_LABELS[speed.id]} · ${speed.priceMultiple}×${long ? " price" : ""}`;
}

/**
 * The selected model's speed and context rows. Reasoning is not here: it
 * lives in the model card only (ModelDetailCard), so it is shown once.
 */
export function ModelPickerSettings({
	model,
	speed,
	onSpeedChange,
	alternateContext = false,
	onAlternateContextChange,
	context,
}: {
	model: SessionModel;
	speed: ComposerSpeed;
	onSpeedChange?: (speed: ComposerSpeed) => void;
	alternateContext?: boolean;
	onAlternateContextChange?: (alternate: boolean) => void;
	/** A fixed context window to show, not a choice (a computer's runner has none). */
	context?: string | null;
}) {
	const selectedSpeed = model.speeds.find((option) => option.id === speed);
	const window = model.contextWindow;
	return (
		<div className="model-picker-settings">
			<p className="model-picker-current">{model.label}</p>
			{onSpeedChange && model.speeds.length ? (
				<div className="model-picker-setting">
					<Zap size={16} aria-hidden="true" />
					<span>Speed</span>
					<MenuSelect
						value={selectedSpeed?.id ?? "standard"}
						onValueChange={(id) =>
							onSpeedChange(id === "standard" ? "" : (id as ComposerSpeed))
						}
						valueLabel={
							selectedSpeed ? speedLabel(selectedSpeed, false) : "Standard"
						}
						options={[
							{ value: "standard", label: "Standard" },
							...model.speeds.map((option) => ({
								value: option.id,
								label: speedLabel(option),
								textValue: SPEED_LABELS[option.id],
							})),
						]}
						className="model-reasoning-select"
						side="right"
						aria-label="Speed"
					/>
				</div>
			) : onSpeedChange ? (
				// No faster mode for this model: the row stays, so the picker does not
				// change shape when the model does.
				<div
					className="model-picker-setting"
					data-kind="speed-unavailable"
					title="This model has no faster mode."
				>
					<Zap size={16} aria-hidden="true" />
					<span>Speed</span>
					<span className="model-picker-setting-value">Standard only</span>
				</div>
			) : null}
			{context ? (
				<div className="model-picker-setting">
					<Layers size={16} aria-hidden="true" />
					<span>Context</span>
					<span className="model-picker-setting-value">{context}</span>
				</div>
			) : null}
			{onAlternateContextChange && window ? (
				<div className="model-picker-setting">
					<Layers size={16} aria-hidden="true" />
					<span>Context</span>
					<MenuSelect
						value={alternateContext ? "alternate" : "standard"}
						onValueChange={(id) => onAlternateContextChange(id === "alternate")}
						options={[
							{
								value: "standard",
								label: contextWindowLabel(window.standard),
							},
							{
								value: "alternate",
								label: contextWindowLabel(window.alternate),
								...(window.note ? { title: window.note } : {}),
							},
						].sort(
							(a, b) =>
								(a.value === "standard" ? window.standard : window.alternate) -
								(b.value === "standard" ? window.standard : window.alternate),
						)}
						className="model-reasoning-select"
						side="right"
						aria-label="Context window"
					/>
				</div>
			) : null}
		</div>
	);
}
