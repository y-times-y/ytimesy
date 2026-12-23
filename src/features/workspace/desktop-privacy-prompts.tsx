import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useServerFn } from "@tanstack/react-start";
import { TRAINING_POLICY_VERSION } from "#/content/legal/versions";
import { writeCloudConsentFlag } from "#/domain/cloud-use-consent";
import { shownError } from "#/lib/shown-error";
import { DesktopPrivacyCard } from "./desktop-privacy-card";
import { answerCloudConsentFn } from "./training-consent.fn";

/**
 * A cloud send for an account that never answered (the desktop app asks no
 * question at sign-in). Continue records the answer and then the send goes;
 * Cancel sends nothing and leaves the draft.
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
			pending={record.isPending}
			error={shownError(record.error)}
			onContinue={({ training }) => record.mutate(training)}
			onCancel={props.onCancel}
		/>
	);
}
