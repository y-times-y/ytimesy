import "./training-consent-prompt.css";
import { useState } from "react";
import { DetailsTip } from "#/components/details-tip";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import {
	useLocalFirstActive,
	useLocalOnlyActive,
} from "#/domain/local-first-active";
import { UsageChoice } from "../analytics/usage-choice";
import { TRAINING_DETAILS } from "./training-consent-settings";

/**
 * The desktop app's one privacy card: what stays on this computer and the
 * usage and crash reports choice first, then (only for an account that has
 * not answered) the cloud choice. Every switch starts off. The same card is
 * the dialog shown before a first cloud send for an account that never
 * answered (variant "dialog": only the cloud part, with Cancel).
 *
 * Wording must be true for the user's mode: the stronger "saved only on this
 * computer, never on ytimesy's servers" line needs the local-only mode
 * (useLocalOnlyActive); with local storage but not that mode the server still
 * keeps a short record of each chat; until the app says so, and whenever local
 * storage is off, the card says what is true today.
 */

export const LOCAL_PRIVACY_TITLE = "Your local work stays private";

export function localPrivacyLines(
	localStorageActive: boolean,
	localOnly = false,
): string[] {
	const provider =
		"The model call goes straight from this computer to the provider.";
	if (localStorageActive && localOnly)
		return [
			"Chats on this computer are saved only on this computer, encrypted, and never on ytimesy's servers.",
			provider,
		];
	// Content stays here, but the server still keeps a short record of each chat
	// and the folders the computer reports: say that, not the stronger line.
	if (localStorageActive)
		return [
			"Chats on this computer are saved on this computer, encrypted. ytimesy's servers keep only that a chat exists, when it ran and the folders you added, never its messages or files.",
			provider,
		];
	return [
		"Chats on this computer run on this computer. So your other devices can see them, they are saved in your account.",
		provider,
	];
}

export const CLOUD_SECTION_TITLE = "If you use cloud agents";
export const CLOUD_SECTION_LINE =
	"Those chats run on ytimesy's servers and are saved in your account.";
export const CLOUD_SWITCH_LABEL = "Let ytimesy learn from my cloud chats";
export const CLOUD_DIALOG_TITLE = "Run this in the cloud?";

export type DesktopPrivacyChoices = {
	readonly telemetry: boolean;
	readonly training: boolean;
};

function CloudChoice(props: {
	readonly enabled: boolean;
	readonly onChange: (enabled: boolean) => void;
	readonly disabled?: boolean;
}) {
	return (
		<div className="flex items-start gap-4 rounded-lg border bg-background/40 p-3 text-sm">
			<div className="flex flex-1 flex-col gap-1">
				<label
					htmlFor="cloud-training-choice"
					className="font-medium text-foreground"
				>
					{CLOUD_SWITCH_LABEL}
				</label>
				<DetailsTip>{TRAINING_DETAILS}</DetailsTip>
			</div>
			<Switch
				id="cloud-training-choice"
				checked={props.enabled}
				disabled={props.disabled}
				onCheckedChange={props.onChange}
				className="mt-0.5"
			/>
		</div>
	);
}

export function DesktopPrivacyCard(props: {
	/** "onboarding": right after sign-in. "dialog": before a first cloud send. */
	readonly variant: "onboarding" | "dialog";
	/** Ask about usage and crash reports (not once this computer chose). */
	readonly telemetry: boolean;
	/** Ask about the cloud (not once the account answered). */
	readonly cloud: boolean;
	readonly pending?: boolean;
	readonly error?: string;
	readonly onContinue: (choices: DesktopPrivacyChoices) => void;
	/** The dialog's Cancel: sends nothing and leaves the draft. */
	readonly onCancel?: () => void;
}) {
	const [telemetry, setTelemetry] = useState(false);
	const [training, setTraining] = useState(false);
	const localActive = useLocalFirstActive();
	const localOnly = useLocalOnlyActive();
	const dialog = props.variant === "dialog";
	return (
		<section
			role="dialog"
			aria-labelledby="desktop-privacy-title"
			aria-modal={dialog || undefined}
			className="training-card fixed right-4 bottom-4 z-[250] flex w-[min(28rem,calc(100vw-2rem))] flex-col gap-3 rounded-lg border bg-background p-4 text-sm shadow-lg"
		>
			<h2 id="desktop-privacy-title" className="font-semibold">
				{dialog ? CLOUD_DIALOG_TITLE : "Your privacy"}
			</h2>
			{props.telemetry && !dialog ? (
				<section className="flex flex-col gap-2" aria-label="On this computer">
					<h3 className="font-medium">{LOCAL_PRIVACY_TITLE}</h3>
					{localPrivacyLines(localActive, localOnly).map((line) => (
						<p key={line} className="text-muted-foreground">
							{line}
						</p>
					))}
					<UsageChoice
						enabled={telemetry}
						onChange={setTelemetry}
						disabled={props.pending}
					/>
				</section>
			) : null}
			{props.cloud ? (
				<section className="flex flex-col gap-2" aria-label="Cloud agents">
					{dialog ? null : (
						<h3 className="font-medium">{CLOUD_SECTION_TITLE}</h3>
					)}
					<p className="text-muted-foreground">{CLOUD_SECTION_LINE}</p>
					<CloudChoice
						enabled={training}
						onChange={setTraining}
						disabled={props.pending}
					/>
				</section>
			) : null}
			{props.error ? (
				<p role="alert" className="text-destructive">
					{props.error}
				</p>
			) : null}
			<div className="flex justify-end gap-2">
				{dialog && props.onCancel ? (
					<Button
						type="button"
						variant="ghost"
						disabled={props.pending}
						onClick={props.onCancel}
					>
						Cancel
					</Button>
				) : null}
				<Button
					type="button"
					disabled={props.pending}
					onClick={() => props.onContinue({ telemetry, training })}
				>
					{props.pending ? "Saving…" : "Continue"}
				</Button>
			</div>
		</section>
	);
}
