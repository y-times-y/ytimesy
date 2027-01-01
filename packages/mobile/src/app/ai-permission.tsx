import { router } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { phoneAppPage } from "#/domain/phone-app-page";
import { openLink } from "@/components/markdown";
import { Sheet } from "@/components/sheet";
import { Button, Card, ErrorNote, Toggle, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { BASE_URL } from "@/lib/config";
import { space } from "@/lib/theme";
import {
	saveTrainingChoice,
	settlePermission,
	trainingChoiceStart,
} from "@/stores/ai-permission";

/** Asked once, before anything a person writes goes to an AI company. */
export default function AiPermissionSheet() {
	/** Undefined until read; null when there is nothing to choose. */
	const [training, setTraining] = useState<boolean | null | undefined>();
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		void trainingChoiceStart().then(setTraining);
		// Closed any other way than by agreeing.
		return () => settlePermission(false);
	}, []);
	const agree = async () => {
		setBusy(true);
		setError(null);
		try {
			if (typeof training === "boolean") await saveTrainingChoice(training);
			settlePermission(true);
			router.back();
		} catch (cause) {
			setError(errorMessage(cause));
			setBusy(false);
		}
	};
	return (
		<Sheet testID="ai-permission" title="Before your first message">
			<Txt tone="secondary">
				ytimesy sends your messages, images and the code your agents read to the
				AI company whose model you pick, such as OpenAI, Anthropic or xAI.
			</Txt>
			{training === null ? null : (
				<Card>
					<View style={styles.row}>
						<View style={styles.grow}>
							<Txt size="row" tone="strong">
								Help improve ytimesy
							</Txt>
							<Txt size="label" tone="secondary">
								Cloud threads only
							</Txt>
						</View>
						{training === undefined ? null : (
							<Toggle
								label="Help improve ytimesy"
								on={training}
								onChange={setTraining}
								testID="training-choice"
							/>
						)}
					</View>
					<Txt size="small" tone="muted">
						Lets us learn from your messages, code and test results. Never from
						what the AI writes. Change it anytime in Settings.
					</Txt>
					<Txt
						accessibilityRole="link"
						onPress={() => openLink(phoneAppPage(BASE_URL, "/training"))}
						size="small"
						tone="link"
					>
						What we use
					</Txt>
				</Card>
			)}
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy}
				disabled={training === undefined}
				onPress={agree}
				testID="agree-and-send"
				title="Agree and send"
			/>
			<Txt
				accessibilityRole="link"
				onPress={() => openLink(phoneAppPage(BASE_URL, "/privacy"))}
				size="small"
				style={styles.policy}
				tone="link"
			>
				Privacy policy
			</Txt>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	row: { alignItems: "center", flexDirection: "row", minHeight: 40 },
	grow: { flex: 1 },
	policy: { paddingVertical: space.xs, textAlign: "center" },
});
