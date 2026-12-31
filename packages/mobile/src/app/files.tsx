import { FlashList } from "@shopify/flash-list";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { ChevronRight, File, Folder } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { StyleSheet, View } from "react-native";
import type { WorkspaceExplorerListing } from "#/domain/workspace-explorer";
import { Field } from "@/components/field";
import { Empty, Icon, Loading, Press, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { type FileEntry, findFiles, folderEntries } from "@/lib/files";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";

/** Each thread's listing, so going into a folder shows it at once. */
const listings = new Map<string, readonly string[]>();

/** A thread's files, one folder at a time, or found by name from any of them. */
export default function FilesScreen() {
	const {
		projectId,
		chatId,
		folder = "",
	} = useLocalSearchParams<{
		projectId: string;
		chatId: string;
		folder?: string;
	}>();
	const [paths, setPaths] = useState<readonly string[] | null>(
		folder ? (listings.get(chatId) ?? null) : null,
	);
	const [query, setQuery] = useState("");
	const [error, setError] = useState<string | null>(null);
	const read = useCallback(async () => {
		setError(null);
		try {
			const listing = await call<WorkspaceExplorerListing>("files", {
				projectId,
				sessionId: chatId,
			});
			if (listing.paths.length) listings.set(chatId, listing.paths);
			setPaths(listing.paths);
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, [projectId, chatId]);
	const known = folder !== "" && paths !== null;
	useEffect(() => {
		if (!known) void read();
	}, [known, read]);
	const searching = query.trim().length > 0;
	const entries = useMemo(
		() =>
			!paths
				? []
				: searching
					? findFiles(paths, query)
					: folderEntries(paths, folder),
		[paths, query, searching, folder],
	);
	const open = (entry: FileEntry) =>
		entry.folder
			? router.push({
					pathname: "/files",
					params: { projectId, chatId, folder: entry.path },
				})
			: router.push({
					pathname: "/file",
					params: { projectId, chatId, path: entry.path },
				});
	return (
		<View style={styles.screen} testID="files-screen">
			<Stack.Screen options={{ title: folder || "Files" }} />
			{error ? (
				<Empty
					action={{ title: "Try again", onPress: () => void read() }}
					detail={error}
					title="Could not read the files"
				/>
			) : !paths ? (
				<Loading />
			) : !paths.length ? (
				<Empty
					action={{ title: "Look again", onPress: () => void read() }}
					detail="They show once the thread's machine has started."
					title="No files yet"
				/>
			) : (
				<>
					<View style={[styles.search, column]}>
						<Field
							accessibilityLabel="Find a file"
							onChangeText={setQuery}
							placeholder="Find a file"
							returnKeyType="search"
							testID="find-file"
							value={query}
						/>
					</View>
					<FlashList
						contentContainerStyle={styles.list}
						data={entries}
						keyboardShouldPersistTaps="handled"
						keyExtractor={({ path }) => path}
						ListEmptyComponent={
							<Txt size="label" style={styles.none} tone="muted">
								No files match.
							</Txt>
						}
						renderItem={({ item }) => (
							<Press
								accessibilityLabel={item.path}
								onPress={() => open(item)}
								sink={0.99}
								style={[styles.row, column]}
							>
								<Icon
									of={item.folder ? Folder : File}
									tint={item.folder ? color.secondary : color.muted}
								/>
								<View style={styles.names}>
									<Txt numberOfLines={1} size="row">
										{item.name}
									</Txt>
									{searching && item.path !== item.name ? (
										<Txt
											ellipsizeMode="head"
											numberOfLines={1}
											size="small"
											tone="muted"
										>
											{item.path.slice(0, -item.name.length - 1)}
										</Txt>
									) : null}
								</View>
								{item.folder ? (
									<Icon of={ChevronRight} size={16} tint={color.faint} />
								) : null}
							</Press>
						)}
					/>
				</>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	search: {
		paddingBottom: space.sm,
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
	},
	list: { paddingBottom: space.xl * 2, paddingHorizontal: space.lg },
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 52,
	},
	names: { flex: 1, gap: 1 },
	none: { paddingVertical: space.lg },
});
