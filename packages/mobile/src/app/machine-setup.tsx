import { router, useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { detectedSetupLine } from "#/domain/environment-detection";
import {
	ENVIRONMENT_SETUP_PROMPT,
	RERUN_SETUP_LABEL,
} from "#/domain/environment-setup";
import { Sheet } from "@/components/sheet";
import { Button, Card, ErrorNote, Loading, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { setupLine } from "@/lib/project-settings";
import { space } from "@/lib/theme";
import { chatFor } from "@/stores/chat";
import { newThread } from "@/stores/here";
import {
	readSetup,
	retrySetup,
	useProjectSettings,
} from "@/stores/project-settings";

/** How often a setup that runs is read again. */
const WATCH_MS = 4000;

/** How a project's machine was made ready, and doing it again. */
export default function MachineSetupSheet() {
	const { projectId } = useLocalSearchParams<{ projectId: string }>();
	const { setup } = useProjectSettings(projectId);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);
	const load = useCallback(
		() =>
			readSetup(projectId).then(
				() => setError(null),
				(cause) => setError(errorMessage(cause)),
			),
		[projectId],
	);
	const line = setup ? setupLine(setup) : null;
	const failed = line?.title.includes("failed") ?? false;
	const runs = Boolean(setup) && !failed && line?.title !== "Environment ready";
	useEffect(() => void load(), [load]);
	useEffect(() => {
		if (!runs) return;
		const timer = setInterval(() => void load(), WATCH_MS);
		return () => clearInterval(timer);
	}, [runs, load]);

	const retry = async () => {
		if (!setup) return;
		setBusy(true);
		setError(null);
		try {
			await retrySetup(projectId, setup);
			haptic("success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(false);
		}
	};
	const rerun = () => {
		router.dismissAll();
		newThread(projectId);
		void chatFor(projectId, null).send(ENVIRONMENT_SETUP_PROMPT);
	};
	const reason =
		setup?.build?.failure?.output?.trim() ||
		setup?.build?.errorMessage ||
		setup?.errorMessage;
	return (
		<Sheet testID="machine-setup" title="Machine setup">
			{setup === undefined && !error ? <Loading /> : null}
			{setup === null ? (
				<Txt tone="secondary">Set up when its first thread starts.</Txt>
			) : null}
			{line ? (
				<View style={styles.lines}>
					<Txt size="row">{line.title}</Txt>
					{line.when ? (
						<Txt size="small" tone="muted">
							{line.when}
						</Txt>
					) : null}
				</View>
			) : null}
			{failed && reason ? (
				<Card>
					<Txt numberOfLines={12} selectable size="code" tone="secondary">
						{reason}
					</Txt>
				</Card>
			) : null}
			{setup?.setup?.map((repository) => {
				const said = detectedSetupLine(repository);
				return (
					<View key={repository.repositoryId} style={styles.lines}>
						<Txt size="label">{repository.fullName}</Txt>
						<Txt size="small" tone="muted">
							{said ?? "Uses its saved setup."}
						</Txt>
					</View>
				);
			})}
			{error ? <ErrorNote message={error} /> : null}
			{failed ? (
				<Button
					busy={busy}
					onPress={() => void retry()}
					testID="retry-setup"
					title="Retry"
				/>
			) : null}
			<View style={styles.lines}>
				<Button
					disabled={busy || runs || setup === undefined}
					kind="quiet"
					onPress={rerun}
					testID="rerun-setup"
					title={RERUN_SETUP_LABEL}
				/>
				<Txt size="small" style={styles.note} tone="muted">
					An agent does it in a new thread.
				</Txt>
			</View>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	lines: { gap: space.xs },
	note: { textAlign: "center" },
});
