import { FlashList } from "@shopify/flash-list";
import { router, Stack } from "expo-router";
import { Pin, Plus, Search } from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { RefreshControl, StyleSheet, TextInput, View } from "react-native";
import type { MemoryRow } from "#/domain/memory-overview";
import { memoryToday } from "#/domain/memory-repo";
import {
	Empty,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Toggle,
	Txt,
} from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { memorySections } from "@/lib/memory";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { readMemory, turnMemory, useMemory } from "@/stores/memory";

type Item =
	| { kind: "heading"; id: string; title: string; count: number }
	| { kind: "line"; id: string; row: MemoryRow };

/** What the agents remember, grouped by where it applies. */
export default function MemoryScreen() {
	const projects = useApp((state) => state.projects);
	const { files, available, on } = useMemory();
	const [query, setQuery] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);
	const load = useCallback(async () => {
		setError(null);
		await readMemory().catch((cause) => setError(errorMessage(cause)));
	}, []);
	useEffect(() => void load(), [load]);
	const items = useMemo(
		() =>
			memorySections(files ?? {}, projects, query, memoryToday()).flatMap(
				({ id, title, rows }): Item[] => [
					{ kind: "heading", id, title, count: rows.length },
					...rows.map(
						(row): Item => ({
							kind: "line",
							id: `${row.path}:${row.line}`,
							row,
						}),
					),
				],
			),
		[files, projects, query],
	);
	if (!files || !available)
		return error ? (
			<Empty
				action={{ title: "Try again", onPress: () => void load() }}
				detail={error}
				title="Could not load"
			/>
		) : available ? (
			<Loading />
		) : (
			<Empty title="Memory is unavailable" />
		);
	return (
		<View style={styles.screen}>
			<Stack.Screen
				options={{
					headerRight: () => (
						<IconButton
							icon={Plus}
							label="New memory"
							onPress={() => router.push("/memory-line")}
							testID="new-memory"
						/>
					),
				}}
			/>
			<View style={[styles.top, column]}>
				<View style={styles.search}>
					<Icon of={Search} size={17} tint={color.muted} />
					<TextInput
						accessibilityLabel="Search memory"
						autoCorrect={false}
						clearButtonMode="while-editing"
						keyboardAppearance="dark"
						maxFontSizeMultiplier={1.4}
						onChangeText={setQuery}
						placeholder="Search"
						placeholderTextColor={color.muted}
						returnKeyType="search"
						selectionColor={color.link}
						style={styles.input}
						value={query}
					/>
				</View>
				<View style={styles.switch}>
					<View style={styles.grow}>
						<Txt size="row">Remember across threads</Txt>
						<Txt size="small" tone="muted">
							For cloud threads
						</Txt>
					</View>
					<Toggle
						label="Remember across threads"
						on={on}
						onChange={(next) => {
							setError(null);
							void turnMemory(next).catch((cause) =>
								setError(errorMessage(cause)),
							);
						}}
						testID="memory-on"
					/>
				</View>
				{error ? <ErrorNote message={error} /> : null}
			</View>
			<FlashList
				contentContainerStyle={styles.list}
				data={items}
				getItemType={({ kind }) => kind}
				keyboardDismissMode="on-drag"
				keyboardShouldPersistTaps="handled"
				keyExtractor={({ id }) => id}
				ListEmptyComponent={
					<View style={styles.fill}>
						<Empty
							title={
								query.trim() ? "No memories match" : "Nothing remembered yet"
							}
						/>
					</View>
				}
				refreshControl={
					<RefreshControl
						onRefresh={() => {
							setPulling(true);
							void load().finally(() => setPulling(false));
						}}
						refreshing={pulling}
						tintColor={color.muted}
					/>
				}
				renderItem={({ item }) =>
					item.kind === "heading" ? (
						<View accessibilityRole="header" style={[styles.heading, column]}>
							<Txt size="small" tone="secondary" weight="600">
								{item.title}
							</Txt>
							<Txt size="small" tone="muted">
								{item.count}
							</Txt>
						</View>
					) : (
						<Press
							accessibilityHint={item.row.rule ? "Always used" : undefined}
							onPress={() =>
								router.push({
									pathname: "/memory-line",
									params: { path: item.row.path, line: String(item.row.line) },
								})
							}
							sink={0.985}
							style={[styles.line, column]}
						>
							<Txt size="label" style={styles.grow}>
								{item.row.text}
							</Txt>
							{item.row.rule ? (
								<Icon of={Pin} size={15} tint={color.attention} />
							) : null}
						</Press>
					)
				}
				testID="memory-list"
			/>
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	top: { gap: space.sm, paddingHorizontal: space.lg },
	search: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderRadius: 20,
		flexDirection: "row",
		gap: space.sm,
		height: 40,
		paddingHorizontal: space.md,
	},
	input: {
		color: color.text,
		flex: 1,
		fontSize: 16,
		height: 40,
		paddingVertical: 0,
	},
	switch: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 56,
	},
	grow: { flex: 1 },
	list: { paddingBottom: space.xl * 2 },
	fill: { minHeight: 360 },
	heading: {
		flexDirection: "row",
		gap: 6,
		paddingBottom: space.xs,
		paddingHorizontal: space.lg,
		paddingTop: space.lg,
	},
	line: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 48,
		paddingHorizontal: space.lg,
		paddingVertical: space.sm + 2,
	},
});
