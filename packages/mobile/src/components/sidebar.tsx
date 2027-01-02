import { FlashList } from "@shopify/flash-list";
import { Image } from "expo-image";
import { router } from "expo-router";
import {
	Brain,
	ChevronDown,
	ChevronRight,
	CircleDot,
	Download,
	FolderPlus,
	GitPullRequest,
	Laptop,
	Search,
	Settings,
	SquarePen,
} from "lucide-react-native";
import {
	type ComponentRef,
	type RefObject,
	useEffect,
	useMemo,
	useState,
} from "react";
import {
	RefreshControl,
	ScrollView,
	StyleSheet,
	TextInput,
	View,
} from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { projectColor, sidebarStatusSections } from "#/domain/sidebar-chats";
import { matchesWords } from "#/domain/sidebar-search";
import { ChatRow, SuperAgentRow } from "@/components/chat-row";
import { Empty, Icon, IconButton, Loading, Press, Txt } from "@/components/ui";
import { type Chat, canStartIn, projectName, sectionOf } from "@/lib/chats";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import {
	askComputerAgain,
	type ComputerNote,
	refresh,
	useApp,
} from "@/stores/app";
import { newThread, startingProject, useHere } from "@/stores/here";
import { getUpdate, useUpdate } from "@/stores/update";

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
		...chats
			.filter((chat) => chat.role === "y2")
			.map((chat): Row => ({ kind: "agent", id: chat.id, chat })),
		...group("Needs you", sections.needsYou, sections.needsYou.length),
		...group("Working", sections.working, sections.working.length),
		...group("Recent", sections.done, sections.doneTotal),
		...(sections.doneHidden || (showAll && sections.doneTotal > 8)
			? [{ kind: "more", id: "more", hidden: sections.doneHidden } as const]
			: []),
	];
}

/** The web sidebar's pages, in its order. */
const PAGES = [
	{ title: "Issues", path: "/issues", icon: CircleDot },
	{ title: "Pull requests", path: "/pulls", icon: GitPullRequest },
	{ title: "Memory", path: "/memory", icon: Brain },
] as const;

const COMPUTER_SAYS: Record<ComputerNote["state"], string> = {
	off: "Off, or ytimesy is not open there",
	asking: "Waiting. Allow it there if asked",
	denied: "Not allowed. Tap to ask again",
	failed: "Could not be read. Tap to try again",
};

/** A computer whose threads are not in the list, and why. */
function ComputerLine({ note }: { note: ComputerNote }) {
	return (
		<Press
			disabled={note.state === "asking"}
			onPress={() => {
				haptic("tap");
				void askComputerAgain(note.id);
			}}
			quietlyDisabled
			style={styles.link}
			testID={`computer-${note.state}`}
		>
			<View style={styles.linkIcon}>
				<Icon
					of={Laptop}
					size={19}
					tint={note.state === "asking" ? color.attention : color.muted}
				/>
			</View>
			<View style={styles.shrink}>
				<Txt numberOfLines={1} size="row" tone="secondary">
					{note.name}
				</Txt>
				<Txt numberOfLines={2} size="small" tone="muted">
					{note.detail ?? COMPUTER_SAYS[note.state]}
				</Txt>
			</View>
		</Press>
	);
}

/** Everything that is not the thread on screen. */
export function Sidebar({
	search: field,
}: {
	search: RefObject<ComponentRef<typeof TextInput> | null>;
}) {
	const insets = useSafeAreaInsets();
	const { projectId: last, opened } = useHere();
	const { projects, chats, pulls, loaded, error, account, computers } =
		useApp();
	const updateReady = useUpdate((state) => state.ready);
	const [query, setQuery] = useState("");
	// The search has done its work once a thread opens.
	// biome-ignore lint/correctness/useExhaustiveDependencies: at each opening
	useEffect(() => setQuery(""), [opened]);
	const [only, setOnly] = useState<string | null>(null);
	const [showAll, setShowAll] = useState(false);
	const [pulling, setPulling] = useState(false);
	// Never deferred (`useDeferredValue`, transitions): the list keeps the rows of
	// a render React dropped, then crashes drawing the ones before it.
	const search = query.trim();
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

	const start = startingProject(
		projects.filter(canStartIn),
		chats,
		project ?? last,
	)?.id;
	const filters = projects.filter(
		({ computer }) => !computer || computer.device.online,
	);
	return (
		<View style={[styles.screen, { paddingTop: insets.top }]}>
			<View style={styles.top}>
				<View style={styles.search}>
					<Icon of={Search} size={17} tint={color.muted} />
					<TextInput
						accessibilityLabel="Search threads"
						autoCorrect={false}
						clearButtonMode="while-editing"
						keyboardAppearance="dark"
						maxFontSizeMultiplier={1.4}
						onChangeText={setQuery}
						placeholder="Search"
						placeholderTextColor={color.muted}
						ref={field}
						returnKeyType="search"
						selectionColor={color.link}
						style={styles.searchInput}
						testID="search-threads"
						value={query}
					/>
				</View>
				<IconButton
					disabled={!start}
					icon={SquarePen}
					label="New thread"
					onPress={() => {
						haptic("tap");
						if (start) newThread(start);
					}}
					size={21}
					testID="sidebar-new-thread"
				/>
			</View>
			<FlashList
				contentContainerStyle={styles.list}
				data={rows}
				getItemType={(row) => row.kind}
				keyboardDismissMode="on-drag"
				keyboardShouldPersistTaps="handled"
				keyExtractor={(row) => row.id}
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
							<Empty title={search ? "No threads match" : "No threads yet"} />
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
						{/* In one line: rows here push the threads off the first screen. */}
						<ScrollView
							contentContainerStyle={styles.pages}
							horizontal
							showsHorizontalScrollIndicator={false}
						>
							{PAGES.map(({ title, path, icon }) => (
								<Press
									key={path}
									onPress={() => router.push(path)}
									style={styles.page}
									testID={`open-${path.slice(1)}`}
								>
									<Icon of={icon} size={16} tint={color.text} />
									<Txt size="small" weight="500">
										{title}
									</Txt>
								</Press>
							))}
						</ScrollView>
						<Press
							onPress={() => router.push("/add-project")}
							style={styles.link}
							testID="sidebar-new-project"
						>
							<View style={styles.linkIcon}>
								<Icon of={FolderPlus} size={19} tint={color.text} />
							</View>
							<Txt size="row">New project</Txt>
						</Press>
						{updateReady ? (
							<Press
								onPress={getUpdate}
								style={styles.link}
								testID="get-update"
							>
								<View style={styles.linkIcon}>
									<Icon of={Download} size={19} tint={color.attention} />
								</View>
								<Txt size="row">
									{updateReady === "restart"
										? "Restart to update"
										: "Update ytimesy"}
								</Txt>
							</Press>
						) : null}
						{computers.map((note) => (
							<ComputerLine key={note.id} note={note} />
						))}
						{filters.length > 1 ? (
							<ScrollView
								contentContainerStyle={styles.filters}
								horizontal
								showsHorizontalScrollIndicator={false}
							>
								{[null, ...filters].map((entry) => {
									const selected = project === (entry?.id ?? null);
									return (
										<Press
											accessibilityState={{ selected }}
											key={entry?.id ?? "all"}
											accessibilityHint={
												entry && !entry.computer
													? "Long press for project settings"
													: undefined
											}
											onLongPress={
												entry && !entry.computer
													? () => {
															haptic("select");
															router.push({
																pathname: "/project",
																params: { projectId: entry.id },
															});
														}
													: undefined
											}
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
				style={styles.fillRest}
				testID="thread-list"
			/>
			<Press
				accessibilityLabel="Settings"
				onPress={() => router.push("/settings")}
				style={[styles.account, { paddingBottom: insets.bottom + space.sm }]}
				testID="open-settings"
			>
				<View style={styles.avatar}>
					{account?.image ? (
						<Image source={account.image} style={styles.avatarImage} />
					) : (
						<Txt size="tiny" weight="600">
							{(account?.name || account?.email || " ")[0]?.toUpperCase()}
						</Txt>
					)}
				</View>
				<Txt numberOfLines={1} size="label" style={styles.shrink} weight="500">
					{account?.name || account?.email || "Account"}
				</Txt>
				<View style={styles.gear}>
					<Icon of={Settings} size={19} />
				</View>
			</Press>
		</View>
	);
}

const styles = StyleSheet.create({
	screen: {
		borderColor: color.line,
		borderRightWidth: StyleSheet.hairlineWidth,
		flex: 1,
	},
	top: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		// As tall as the bar of the thread beside it.
		height: 56,
		paddingLeft: space.lg,
		paddingRight: space.md,
	},
	search: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderRadius: 20,
		flex: 1,
		flexDirection: "row",
		gap: space.sm,
		height: 40,
		paddingHorizontal: space.md,
	},
	searchInput: {
		color: color.text,
		flex: 1,
		fontSize: 16,
		height: 40,
		paddingVertical: 0,
	},
	list: { paddingBottom: space.lg },
	fillRest: { flex: 1 },
	pages: {
		gap: space.sm,
		paddingBottom: space.xs,
		paddingHorizontal: space.lg,
	},
	page: {
		alignItems: "center",
		backgroundColor: color.raised,
		borderRadius: 12,
		flexDirection: "row",
		gap: 6,
		height: 40,
		paddingHorizontal: space.md,
	},
	link: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 48,
		paddingHorizontal: space.lg,
	},
	linkIcon: { alignItems: "center", width: 24 },
	gear: { marginLeft: "auto" },
	account: {
		alignItems: "center",
		borderTopColor: color.line,
		borderTopWidth: StyleSheet.hairlineWidth,
		flexDirection: "row",
		gap: space.md,
		paddingHorizontal: space.lg,
		paddingTop: space.md,
	},
	shrink: { flexShrink: 1 },
	avatar: {
		alignItems: "center",
		backgroundColor: color.bubble,
		borderRadius: 15,
		height: 30,
		justifyContent: "center",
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
