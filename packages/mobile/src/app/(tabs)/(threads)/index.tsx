import { FlashList } from "@shopify/flash-list";
import { Image } from "expo-image";
import { router, Stack } from "expo-router";
import { ChevronDown, ChevronRight, Plus } from "lucide-react-native";
import { useDeferredValue, useEffect, useMemo, useState } from "react";
import {
	Platform,
	RefreshControl,
	ScrollView,
	StyleSheet,
	View,
} from "react-native";
import { projectColor, sidebarStatusSections } from "#/domain/sidebar-chats";
import { matchesWords } from "#/domain/sidebar-search";
import { ChatRow, SuperAgentRow } from "@/components/chat-row";
import { openLink } from "@/components/markdown";
import { Empty, Icon, IconButton, Loading, Press, Txt } from "@/components/ui";
import { type Chat, projectName, sectionOf } from "@/lib/chats";
import { BASE_URL } from "@/lib/config";
import { haptic } from "@/lib/haptics";
import { showApp } from "@/lib/splash";
import { color, space } from "@/lib/theme";
import { refresh, useApp } from "@/stores/app";

type Row =
	| { kind: "agent"; id: string; chat: Chat }
	| { kind: "heading"; id: string; title: string; count: number }
	| { kind: "chat"; id: string; chat: Chat }
	| { kind: "more"; id: string; hidden: number };

function homeRows(chats: readonly Chat[], showAll: boolean): Row[] {
	const threads = chats.filter((chat) => chat.role !== "y2");
	const sections = sidebarStatusSections(threads, sectionOf, showAll);
	const group = (
		title: string,
		listed: readonly Chat[],
		count: number,
	): Row[] =>
		listed.length
			? [
					{ kind: "heading", id: title, title, count },
					...listed.map((chat): Row => ({ kind: "chat", id: chat.id, chat })),
				]
			: [];
	return [
		...group("Needs you", sections.needsYou, sections.needsYou.length),
		...chats
			.filter((chat) => chat.role === "y2")
			.map((chat): Row => ({ kind: "agent", id: chat.id, chat })),
		...group("Working", sections.working, sections.working.length),
		...group("Recent", sections.done, sections.doneTotal),
		...(sections.doneHidden || (showAll && sections.doneTotal > 8)
			? [{ kind: "more", id: "more", hidden: sections.doneHidden } as const]
			: []),
	];
}

export default function ThreadsScreen() {
	const { projects, chats, pulls, loaded, error, account } = useApp();
	const [query, setQuery] = useState("");
	const [only, setOnly] = useState<string | null>(null);
	const [showAll, setShowAll] = useState(false);
	const [pulling, setPulling] = useState(false);
	const search = useDeferredValue(query.trim());
	const byId = useMemo(
		() => new Map(projects.map((project) => [project.id, project])),
		[projects],
	);
	// A project that is gone no longer filters.
	const project = only && byId.has(only) ? only : null;
	const rows = useMemo(() => {
		const shown = chats.filter(
			(chat) =>
				(!project || chat.projectId === project) &&
				(!search ||
					matchesWords(
						`${chat.title} ${projectName(byId.get(chat.projectId))}`,
						search,
					)),
		);
		return homeRows(shown, showAll || search !== "");
	}, [chats, project, search, showAll, byId]);

	// With no rows there is no list to wait for.
	const empty = !rows.length;
	useEffect(() => {
		if (empty) showApp();
	}, [empty]);

	const newThread = () => {
		haptic("tap");
		const target = project ?? (projects.length === 1 ? projects[0]?.id : null);
		if (target)
			router.push({
				pathname: "/chat/[id]",
				params: { id: "new", projectId: target },
			});
		else router.push("/new");
	};

	return (
		<>
			<Stack.Screen
				options={{
					headerSearchBarOptions: {
						placeholder: "Search threads",
						hideWhenScrolling: true,
						onChangeText: (event) => setQuery(event.nativeEvent.text),
						onClose: () => setQuery(""),
						textColor: color.text,
						headerIconColor: color.text,
						hintTextColor: color.muted,
					},
					headerLeft: () => (
						<Press
							accessibilityLabel="Settings"
							hitSlop={8}
							onPress={() => router.push("/settings")}
							style={styles.avatar}
							testID="open-settings"
						>
							{account?.image ? (
								<Image source={account.image} style={styles.avatarImage} />
							) : (
								<Txt size="tiny" weight="600">
									{(account?.name || account?.email || " ")[0]?.toUpperCase()}
								</Txt>
							)}
						</Press>
					),
					headerRight: () => (
						<IconButton
							disabled={!projects.length}
							icon={Plus}
							label="New thread"
							onPress={newThread}
							size={23}
							testID="new-thread"
						/>
					),
				}}
			/>
			<FlashList
				contentInsetAdjustmentBehavior="automatic"
				data={rows}
				getItemType={(row) => row.kind}
				keyboardDismissMode="on-drag"
				keyboardShouldPersistTaps="handled"
				keyExtractor={(row) => row.id}
				onLoad={showApp}
				ListEmptyComponent={
					!loaded || error ? (
						<View style={styles.fill}>
							{error ? (
								<Empty
									action={{ title: "Try again", onPress: () => void refresh() }}
									detail={error}
									title="Could not load"
								/>
							) : (
								<Loading />
							)}
						</View>
					) : (
						<View style={styles.fill}>
							{search ? (
								<Empty title="No threads match" />
							) : projects.length ? (
								<Empty
									action={{ title: "New thread", onPress: newThread }}
									title="No threads yet"
								/>
							) : (
								<Empty
									action={{
										title: "Open ytimesy.com",
										onPress: () => openLink(BASE_URL),
									}}
									detail="Add a repository on the web, then start threads here."
									title="No projects yet"
								/>
							)}
						</View>
					)
				}
				ListHeaderComponent={
					<>
						{error && rows.length ? (
							<Txt
								accessibilityRole="alert"
								size="small"
								style={styles.stale}
								tone="muted"
							>
								Could not refresh. {error}
							</Txt>
						) : null}
						{projects.length > 1 ? (
							<ScrollView
								contentContainerStyle={styles.filters}
								horizontal
								showsHorizontalScrollIndicator={false}
							>
								{[null, ...projects].map((entry) => {
									const selected = project === (entry?.id ?? null);
									return (
										<Press
											accessibilityState={{ selected }}
											key={entry?.id ?? "all"}
											onPress={() => {
												haptic("select");
												setOnly(entry?.id ?? null);
											}}
											style={[styles.filter, selected ? styles.filterOn : null]}
										>
											{entry ? (
												<View
													style={[
														styles.dot,
														{ backgroundColor: projectColor(entry.id) },
													]}
												/>
											) : null}
											<Txt
												size="small"
												tone={selected ? "strong" : "secondary"}
												weight="500"
											>
												{entry ? projectName(entry) : "All"}
											</Txt>
										</Press>
									);
								})}
							</ScrollView>
						) : null}
					</>
				}
				refreshControl={
					<RefreshControl
						onRefresh={() => {
							setPulling(true);
							void refresh().finally(() => setPulling(false));
						}}
						refreshing={pulling}
						tintColor={color.muted}
					/>
				}
				renderItem={({ item }) => {
					if (item.kind === "heading")
						return (
							<View accessibilityRole="header" style={styles.heading}>
								<Txt size="small" tone="secondary" weight="600">
									{item.title}
								</Txt>
								<Txt size="small" tone="muted">
									{item.count}
								</Txt>
							</View>
						);
					if (item.kind === "more")
						return (
							<Press onPress={() => setShowAll(!showAll)} style={styles.more}>
								<Txt size="small" tone="muted">
									{item.hidden ? `Show ${item.hidden} more` : "Show fewer"}
								</Txt>
								<Icon
									of={item.hidden ? ChevronRight : ChevronDown}
									size={14}
									tint={color.muted}
								/>
							</Press>
						);
					const owner = byId.get(item.chat.projectId);
					return item.kind === "agent" ? (
						<SuperAgentRow
							chat={item.chat}
							project={owner}
							threads={chats.filter(
								(chat) =>
									chat.projectId === item.chat.projectId && chat.role !== "y2",
							)}
						/>
					) : (
						<ChatRow
							chat={item.chat}
							project={owner}
							pulls={pulls[item.chat.projectId]}
						/>
					);
				}}
				testID="thread-list"
			/>
		</>
	);
}

const styles = StyleSheet.create({
	avatar: {
		alignItems: "center",
		backgroundColor: color.bubble,
		borderRadius: 15,
		height: 30,
		justifyContent: "center",
		// Android sets the title right after it.
		marginRight: Platform.OS === "android" ? space.md : 0,
		overflow: "hidden",
		width: 30,
	},
	avatarImage: { height: 30, width: 30 },
	fill: { minHeight: 420 },
	stale: { paddingHorizontal: space.lg, paddingVertical: space.sm },
	filters: {
		gap: space.sm,
		paddingHorizontal: space.lg,
		paddingVertical: space.sm,
	},
	filter: {
		alignItems: "center",
		borderColor: color.line,
		borderRadius: 17,
		borderWidth: 1,
		flexDirection: "row",
		gap: 6,
		height: 34,
		paddingHorizontal: space.md,
	},
	filterOn: { backgroundColor: color.selected, borderColor: color.faint },
	dot: { borderRadius: 4, height: 7, width: 7 },
	heading: {
		flexDirection: "row",
		gap: 6,
		paddingBottom: space.xs,
		paddingHorizontal: space.lg,
		paddingTop: space.lg + 2,
	},
	more: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.xs,
		minHeight: 44,
		paddingHorizontal: space.lg,
	},
});
