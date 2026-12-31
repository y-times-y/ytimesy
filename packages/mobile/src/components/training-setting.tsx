import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { TrainingConsent } from "#/domain/training-consent";
import { confirm } from "@/components/menu";
import { ErrorNote, Toggle, Txt } from "@/components/ui";
import { ApiError, call, errorMessage } from "@/lib/api";
import { TRAINING_POLICY_SHOWN } from "@/lib/config";

/** "Help improve ytimesy": the account's choice, the same one as on the web. */
export function TrainingSetting() {
	const [on, setOn] = useState<boolean | null>(null);
	const [error, setError] = useState<string | null>(null);
	useEffect(() => {
		call<TrainingConsent>("trainingConsent", {}).then(
			({ enabled }) => setOn(enabled),
			(cause) => setError(errorMessage(cause)),
		);
	}, []);
	const save = async (enabled: boolean) => {
		setError(null);
		setOn(enabled);
		try {
			const saved = await call<TrainingConsent>("saveTrainingConsent", {
				enabled,
				policyVersion: TRAINING_POLICY_SHOWN,
			});
			setOn(saved.enabled);
		} catch (cause) {
			setOn(!enabled);
			setError(
				cause instanceof ApiError && cause.status === 409
					? "Update the app to turn this on."
					: errorMessage(cause),
			);
		}
	};
	const change = (enabled: boolean) => {
		if (!enabled) return void save(false);
		confirm({
			title: "Help improve ytimesy?",
			detail:
				"ytimesy may use your messages, code and test results in cloud threads to improve its agents and train its own models. Never threads on your computer or what the AI writes.",
			action: "Turn on",
			onConfirm: () => void save(true),
		});
	};
	return (
		<View>
			<Txt size="small" tone="secondary" weight="600">
				Privacy
			</Txt>
			<View style={styles.row}>
				<View style={styles.grow}>
					<Txt size="row">Help improve ytimesy</Txt>
					<Txt size="small" tone="muted">
						Cloud threads only
					</Txt>
				</View>
				{on === null ? null : (
					<Toggle
						label="Help improve ytimesy"
						on={on}
						onChange={change}
						testID="training-setting"
					/>
				)}
			</View>
			{error ? <ErrorNote message={error} /> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	row: { alignItems: "center", flexDirection: "row", minHeight: 56 },
	grow: { flex: 1 },
});
