import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import "./training-consent-prompt.css";
import { X } from "lucide-react";
import { lazy, Suspense, useState } from "react";
import { Button } from "#/components/ui/button";
import { Switch } from "#/components/ui/switch";
import { TRAINING_POLICY_VERSION } from "#/content/legal/versions";
import {
	useInDesktopApp,
	useUsageChoicePending,
} from "../analytics/usage-choice";
import { useTrainingChoiceDefault } from "../app/privacy-region";
import { authClient } from "../auth/client";
import { useLegalPromptPending } from "../auth/legal-acceptance-prompt";
import {
	dismissTrainingPromptFn,
	readTrainingPromptFn,
	saveTrainingConsentFn,
} from "./training-consent.fn";
import { TrainingLearnMore } from "./training-consent-settings";

/** Same key as Settings, Privacy (training-consent-settings.tsx). */
const CONSENT_KEY = ["training-consent"];
const PROMPT_KEY = (userId: string | undefined) => ["training-prompt", userId];

/**
 * The "Help improve ytimesy" choice: starts on (off in the EU/UK, see
 * useTrainingChoiceDefault) until the user changes it here.
 * Showing it records nothing; only Continue does (useTrainingChoiceSave).
 */
export function TrainingChoice(props: {
	readonly enabled: boolean;
	readonly onChange: (enabled: boolean) => void;
	readonly disabled?: boolean;
}) {
	return (
		<div className="flex items-start gap-4 rounded-lg border bg-background/40 p-4 text-sm">
			<div className="flex flex-1 flex-col gap-1">
				<label
					htmlFor="training-choice"
					className="font-medium text-foreground"
				>
					Help improve ytimesy
				</label>
				<span className="text-muted-foreground">
					<TrainingLearnMore />
				</span>
				<span className="text-xs text-muted-foreground">
					You can change this anytime in Settings → Privacy.
				</span>
			</div>
			<Switch
				id="training-choice"
				checked={props.enabled}
				disabled={props.disabled}
				onCheckedChange={props.onChange}
				className="mt-0.5"
			/>
		</div>
	);
}

/**
 * Records the shown choice (on or off) with the policy version on screen,
 * source "onboarding". Nothing is written before this runs.
 */
export function useTrainingChoiceSave(userId: string | undefined) {
	const save = useServerFn(saveTrainingConsentFn);
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: (enabled: boolean) =>
			save({
				data: {
					enabled,
					policyVersion: TRAINING_POLICY_VERSION,
					source: "onboarding",
				},
			}),
		onSuccess: (consent) => {
			queryClient.setQueryData(CONSENT_KEY, consent);
			queryClient.setQueryData(PROMPT_KEY(userId), { due: false });
		},
	});
}

function useTrainingPrompt() {
	const session = authClient.useSession();
	const userId = session.data?.user.id;
	const read = useServerFn(readTrainingPromptFn);
	const prompt = useQuery({
		queryKey: PROMPT_KEY(userId),
		queryFn: () => read(),
		enabled: Boolean(userId),
		staleTime: Number.POSITIVE_INFINITY,
	});
	return { session, userId, prompt };
}

/** Whether the training card shows or may be about to: other prompts wait. */
export function useTrainingPromptPending(): boolean {
	const { session, userId, prompt } = useTrainingPrompt();
	if (session.isPending) return true;
	if (!userId || prompt.isError) return false;
	return prompt.isPending || prompt.data?.due === true;
}

/**
 * Shown once to an account that never set training consent (accounts from
 * before the first-run card). Continue records the choice; closing it records
 * no consent (it stays off) and only remembers that the card was seen. Waits
 * for the Terms notice, so one prompt shows at a time.
 */
export function TrainingConsentPrompt({
	hold = false,
}: {
	/** Wait (show nothing yet): the setup card is still asking for GitHub or a model. */
	readonly hold?: boolean;
}) {
	const { userId, prompt } = useTrainingPrompt();
	const legalPending = useLegalPromptPending();
	const queryClient = useQueryClient();
	const dismiss = useServerFn(dismissTrainingPromptFn);
	const close = useMutation({
		mutationFn: () => dismiss(),
		onMutate: () =>
			queryClient.setQueryData(PROMPT_KEY(userId), { due: false }),
	});
	const save = useTrainingChoiceSave(userId);
	// The desktop app has its own single card (desktop-privacy-prompts.tsx):
	// usage and crash reports on this computer, then the cloud choice.
	const desktop = useInDesktopApp();
	const telemetryPending = useUsageChoicePending();
	const trainingDue = prompt.data?.due === true;
	if (!userId || legalPending || hold || prompt.isPending) return null;
	if (desktop) {
		if (!trainingDue && !telemetryPending) return null;
		return (
			<Suspense fallback={null}>
				<DesktopPrivacyPrompt
					userId={userId}
					telemetry={telemetryPending}
					cloud={trainingDue}
				/>
			</Suspense>
		);
	}
	if (!trainingDue) return null;
	return (
		<TrainingConsentCard
			pending={save.isPending}
			error={save.error?.message}
			onContinue={(enabled) => save.mutate(enabled)}
			onDismiss={() => close.mutate()}
		/>
	);
}

const DesktopPrivacyPrompt = lazy(() =>
	import("./desktop-privacy-prompts").then((module) => ({
		default: module.DesktopPrivacyPrompt,
	})),
);

export function TrainingConsentCard(props: {
	readonly pending?: boolean;
	readonly error?: string;
	readonly onContinue: (enabled: boolean) => void;
	readonly onDismiss: () => void;
}) {
	const [enabled, setEnabled] = useState(useTrainingChoiceDefault());
	return (
		<section
			role="dialog"
			aria-labelledby="training-prompt-title"
			className="training-card fixed left-1/2 top-1/2 z-[250] flex w-[calc(100%-2rem)] max-w-md -translate-x-1/2 -translate-y-1/2 flex-col gap-3 rounded-lg border bg-background p-4 text-sm shadow-lg"
		>
			<div className="flex items-center justify-between gap-2">
				<h2 id="training-prompt-title" className="font-semibold">
					Your privacy choice
				</h2>
				<Button
					type="button"
					variant="ghost"
					size="icon"
					aria-label="Close"
					title="Close without changing anything"
					disabled={props.pending}
					onClick={props.onDismiss}
				>
					<X />
				</Button>
			</div>
			<TrainingChoice
				enabled={enabled}
				onChange={setEnabled}
				disabled={props.pending}
			/>
			{props.error ? (
				<p role="alert" className="text-destructive">
					{props.error}
				</p>
			) : null}
			<div className="flex justify-end">
				<Button
					type="button"
					disabled={props.pending}
					onClick={() => props.onContinue(enabled)}
				>
					{props.pending ? "Saving…" : "Continue"}
				</Button>
			</div>
		</section>
	);
}
