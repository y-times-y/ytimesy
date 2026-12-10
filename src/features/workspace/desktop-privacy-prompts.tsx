import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { TRAINING_POLICY_VERSION } from "#/content/legal/versions";
import { writeCloudConsentFlag } from "#/domain/cloud-use-consent";
import { setReplayChoice } from "../analytics/client";
import { DesktopPrivacyCard } from "./desktop-privacy-card";
import { answerCloudConsentFn } from "./training-consent.fn";
import { useTrainingChoiceSave } from "./training-consent-prompt";

/**
 * Right after sign-in in the desktop app: the one privacy card. Usage and
 * crash reports are recorded on this computer (setReplayChoice, which the app
 * reads for its crash reporter); the cloud answer is recorded for the account
 * only when it still has to answer. Nothing is written before Continue.
 */
export function DesktopPrivacyPrompt(props: {
	readonly userId: string;
	readonly telemetry: boolean;
	readonly cloud: boolean;
}) {
	const save = useTrainingChoiceSave(props.userId);
	return (
		<DesktopPrivacyCard
			variant="onboarding"
			telemetry={props.telemetry}
			cloud={props.cloud}
			pending={save.isPending}
			error={save.error?.message}
			onContinue={({ telemetry, training }) => {
				const finish = () => {
					writeCloudConsentFlag(props.userId);
					if (props.telemetry)
						setReplayChoice(telemetry ? "allowed" : "declined");
				};
				if (props.cloud) save.mutate(training, { onSuccess: finish });
				else finish();
			}}
		/>
	);
}

/**
 * The fallback: a cloud send for an account that never answered (it was made
 * on the web earlier, or the answer is older state). The same card, cloud
 * part only. Continue records the answer and then the send goes; Cancel sends
 * nothing and leaves the draft.
 */
export function CloudConsentDialog(props: {
	readonly userId: string;
	readonly onContinue: () => void;
	readonly onCancel: () => void;
}) {
	const answer = useServerFn(answerCloudConsentFn);
	const queryClient = useQueryClient();
	const record = useMutation({
		mutationFn: (enabled: boolean) =>
			answer({ data: { enabled, policyVersion: TRAINING_POLICY_VERSION } }),
		onSuccess: (consent) => {
			queryClient.setQueryData(["training-consent"], consent);
			queryClient.setQueryData(["cloud-consent", props.userId], {
				answered: true,
			});
			writeCloudConsentFlag(props.userId);
			props.onContinue();
		},
	});
	return (
		<DesktopPrivacyCard
			variant="dialog"
			telemetry={false}
			cloud
			pending={record.isPending}
			error={record.error?.message}
			onContinue={({ training }) => record.mutate(training)}
			onCancel={props.onCancel}
		/>
	);
}
