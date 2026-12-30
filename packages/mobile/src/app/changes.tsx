import { FlashList } from "@shopify/flash-list";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { X } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import type { FileChangeEntry } from "#/domain/session-item";
import { Counts, FileDiff } from "@/components/diff";
import { Empty, IconButton, Loading, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { fromMachine } from "@/lib/machine";
import { color, space } from "@/lib/theme";

/** Few files open at once; many start folded, as a list to pick from. */
const OPEN_AT_MOST = 6;

/** Everything a thread's workspace has changed, as diffs. */
export default function ChangesScreen() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
	}>();
	const [changes, setChanges] = useState<readonly FileChangeEntry[] | null>(
		null,
	);
	const [error, setError] = useState<string | null>(null);
	const [waking, setWaking] = useState(false);
	const read = useCallback(async () => {
		setError(null);
		const scope = { projectId, sessionId: chatId };
		try {
			const read = await fromMachine(
				scope,
				() => call<readonly FileChangeEntry[] | null>("changes", scope),
				() => setWaking(true),
			);
			if (read) setChanges(read);
			else setError("The thread's machine did not start.");
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, [projectId, chatId]);
	useEffect(() => void read(), [read]);
	const total = (field: "additions" | "deletions") =>
		(changes ?? []).reduce((sum, change) => sum + change[field], 0);
	return (
		<View style={styles.screen} testID="changes-screen">
			<Stack.Screen
				options={{
					title: "Changes",
					headerLeft:
						Platform.OS === "ios"
							? () => (
									<IconButton icon={X} label="Close" onPress={router.back} />
								)
							: undefined,
				}}
			/>
			{error ? (
				<Empty
					action={{ title: "Try again", onPress: () => void read() }}
					detail={error}
					title="Could not read the changes"
				/>
			) : !changes ? (
				<Loading note={waking ? "Starting the machine" : undefined} />
			) : changes.length ? (
				<FlashList
					contentContainerStyle={styles.list}
					data={changes}
					ItemSeparatorComponent={Gap}
					keyExtractor={({ path }) => path}
					ListHeaderComponent={
						<View style={styles.summary}>
							<Txt size="label" tone="secondary">
								{changes.length} {changes.length === 1 ? "file" : "files"}
							</Txt>
							<Counts
								additions={total("additions")}
								deletions={total("deletions")}
							/>
						</View>
					}
					renderItem={({ item }) => (
						<FileDiff
							change={item}
							startsOpen={changes.length <= OPEN_AT_MOST}
						/>
					)}
				/>
			) : (
				<Empty title="No changes yet" />
			)}
		</View>
	);
}

const Gap = () => <View style={styles.gap} />;

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	list: { padding: space.lg, paddingBottom: space.xl * 2 },
	summary: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		paddingBottom: space.md,
	},
	gap: { height: space.md },
});
