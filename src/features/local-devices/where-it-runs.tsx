import "./local-devices.css";
import { Cloud, Laptop } from "lucide-react";
import { MenuSelect } from "#/components/ui/menu-select";
import type { ComputerChoice } from "#/domain/local-capabilities";
import { REMOTE_STARTS_OFF_TOOLTIP } from "#/domain/remote-starts";

export const WHERE_CLOUD = "cloud";

function Dot({ online }: { online: boolean }) {
	return (
		<span
			className="where-dot"
			data-online={online ? "true" : "false"}
			role="img"
			aria-label={online ? "online" : "offline"}
		/>
	);
}

/**
 * "Where it runs" for a new chat: Cloud, or one of the user's paired
 * computers (name, online dot, "This computer" for the app you are in). An
 * offline or not yet set up computer is listed but cannot be picked. In the
 * desktop app, a short line says what this computer still needs and opens
 * Settings › This computer.
 */
export function WhereItRuns({
	choices,
	value,
	onChange,
	hint,
	onHint,
}: {
	readonly choices: readonly ComputerChoice[];
	/** WHERE_CLOUD or a computer's id. */
	readonly value: string;
	readonly onChange: (value: string) => void;
	/** What this computer still needs, in a few words. */
	readonly hint?: string;
	readonly onHint?: () => void;
}) {
	const picked = choices.find((choice) => choice.id === value);
	return (
		<div
			className="where-it-runs"
			data-kind="where-it-runs"
			data-control="place-toggle"
		>
			{choices.length > 0 ? (
				<MenuSelect
					value={value}
					onValueChange={onChange}
					aria-label="Where it runs"
					valueLabel={
						<span className="where-row">
							{picked ? (
								<Laptop className="size-3.5" aria-hidden />
							) : (
								<Cloud className="size-3.5" aria-hidden />
							)}
							{picked ? picked.name : "Cloud"}
						</span>
					}
					options={[
						{
							value: WHERE_CLOUD,
							textValue: "Cloud",
							label: (
								<span className="where-row">
									<Cloud className="size-3.5" aria-hidden />
									Cloud
								</span>
							),
						},
						...choices.map((choice) => ({
							value: choice.id,
							textValue: choice.name,
							disabled: choice.disabled,
							title:
								choice.note === "remote starts off"
									? `${choice.name}: ${REMOTE_STARTS_OFF_TOOLTIP}`
									: choice.note
										? `${choice.name}: ${choice.note}`
										: choice.name,
							label: (
								<span className="where-row">
									<Dot online={choice.online} />
									{choice.name}
									{choice.here && choice.hostname ? (
										<span className="where-note">{choice.hostname}</span>
									) : null}
									{choice.note ? (
										<span className="where-note">
											{choice.note === "remote starts off"
												? "Remote off"
												: choice.note}
										</span>
									) : null}
								</span>
							),
						})),
					]}
				/>
			) : null}
			{hint ? (
				<button
					type="button"
					className="session-inline-action where-hint"
					onClick={onHint}
				>
					<Laptop className="size-3.5" aria-hidden />
					{hint}
				</button>
			) : null}
		</div>
	);
}
