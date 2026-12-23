import "./local-devices.css";
import { Cloud, Laptop, LoaderCircle } from "lucide-react";
import { useState } from "react";
import type { ChatPlaceView, PlaceTarget } from "#/domain/chat-place-toggle";

type Option = "device" | "cloud";

/**
 * The strip above an open chat's composer: a two-option toggle, "This
 * computer" and "Cloud". The active place is marked; the other option is the
 * action. A disabled option keeps its reason as a tooltip. Moving a cloud
 * chat to a computer with several matching folders opens a short list to pick
 * from first.
 */
export function ChatPlaceToggle({
	view,
	pending,
	error,
	computerName,
	folderLabel,
	errorAction,
	onSelect,
}: {
	/** What fixes the error, shown as a button after it (choose the folder again). */
	readonly errorAction?: {
		readonly label: string;
		readonly busy: boolean;
		readonly run: () => void;
	};
	readonly view: Extract<ChatPlaceView, { show: true }>;
	/** The option being switched to; null when nothing is moving. */
	readonly pending: Option | null;
	readonly error?: string | null;
	/** What the "This computer" option calls the computer a chat is on when it is not this one. */
	readonly computerName?: string;
	/** The project folder a chat on a computer works in, shown after the toggle. */
	readonly folderLabel?: string;
	readonly onSelect: (option: "cloud" | PlaceTarget) => void;
}) {
	const [picking, setPicking] = useState(false);
	const moving = pending !== null;
	const options: readonly {
		readonly id: Option;
		readonly label: string;
		readonly disabled?: string;
		readonly hint?: string;
	}[] = [
		{
			id: "device",
			label: computerName ?? "This computer",
			...(view.device.disabled ? { disabled: view.device.disabled } : {}),
			...(view.device.hint ? { hint: view.device.hint } : {}),
		},
		{
			id: "cloud",
			label: "Cloud",
			...(view.cloud.disabled ? { disabled: view.cloud.disabled } : {}),
			...(view.cloud.hint ? { hint: view.cloud.hint } : {}),
		},
	];

	function choose(option: Option) {
		if (moving || option === view.active) return;
		if (option === "cloud") return onSelect("cloud");
		const [only] = view.device.targets;
		if (view.device.targets.length === 1 && only) return onSelect(only);
		setPicking((open) => !open);
	}

	function arrow(event: React.KeyboardEvent<HTMLElement>) {
		if (
			!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)
		)
			return;
		event.preventDefault();
		const radios = Array.from(
			event.currentTarget.querySelectorAll<HTMLElement>('[role="radio"]'),
		);
		const index = radios.indexOf(document.activeElement as HTMLElement);
		const step = event.key === "ArrowLeft" || event.key === "ArrowUp" ? -1 : 1;
		radios[(index + step + radios.length) % radios.length]?.focus();
	}

	return (
		<div
			className="chat-place"
			data-kind="chat-place"
			data-control="place-toggle"
		>
			<div
				className="chat-place-toggle"
				role="radiogroup"
				aria-label="Where this chat runs"
				aria-busy={moving}
				onKeyDown={arrow}
			>
				{options.map((option) => {
					const active = option.id === view.active;
					const Icon = option.id === "device" ? Laptop : Cloud;
					return (
						// biome-ignore lint/a11y/useSemanticElements: radio semantics on a button, so a disabled option can still carry its reason
						<button
							key={option.id}
							type="button"
							role="radio"
							aria-checked={active}
							aria-disabled={option.disabled ? true : undefined}
							tabIndex={active || (!option.disabled && !moving) ? 0 : -1}
							className="chat-place-option"
							data-option={option.id}
							data-active={active ? "true" : "false"}
							data-disabled={option.disabled || moving ? "true" : undefined}
							title={
								option.disabled ??
								(active
									? undefined
									: (option.hint ??
										(option.id === "cloud"
											? "Move this chat to the cloud"
											: "Move this chat to a computer")))
							}
							onClick={() => {
								if (option.disabled) return;
								choose(option.id);
							}}
						>
							{pending === option.id ? (
								<LoaderCircle
									className="size-3.5 motion-safe:animate-spin"
									aria-hidden
								/>
							) : (
								<Icon className="size-3.5" aria-hidden />
							)}
							{pending === option.id ? "Moving…" : option.label}
						</button>
					);
				})}
			</div>
			{folderLabel ? (
				<span className="chat-place-folder">{folderLabel}</span>
			) : null}
			{picking && !moving ? (
				<ul className="chat-place-targets" aria-label="Choose a folder">
					{view.device.targets.map((target) => (
						<li key={`${target.deviceId}:${target.folder}`}>
							<button
								type="button"
								className="session-inline-action"
								title={target.folder}
								onClick={() => {
									setPicking(false);
									onSelect(target);
								}}
							>
								{target.here ? "This computer" : target.deviceName} ·{" "}
								{target.folderName}
							</button>
						</li>
					))}
				</ul>
			) : null}
			{error ? (
				<span role="alert" className="session-attachment-error">
					{error}
				</span>
			) : null}
			{error && errorAction ? (
				<button
					type="button"
					className="session-inline-action"
					data-kind="chat-place-error-action"
					disabled={errorAction.busy}
					onClick={errorAction.run}
				>
					{errorAction.label}
				</button>
			) : null}
		</div>
	);
}
