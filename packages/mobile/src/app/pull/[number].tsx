import { Stack, useLocalSearchParams } from "expo-router";
import {
	CircleCheck,
	CircleDot,
	CircleMinus,
	CircleX,
	Globe,
} from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import type {
	PullRequestCheck,
	PullRequestDetail,
} from "#/domain/pull-request-review";
import { Counts, FileDiff } from "@/components/diff";
import { Markdown, openLink } from "@/components/markdown";
import { confirm } from "@/components/menu";
import {
	Button,
	Empty,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Txt,
} from "@/components/ui";
import { errorMessage, getJson, postJson } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { readOpenPulls, useApp } from "@/stores/app";

const PATH = "/api/github/pull-request";
const OPEN_AT_MOST = 4;

const CHECK = {
	passed: { icon: CircleCheck, tint: color.success },
	failed: { icon: CircleX, tint: color.failure },
	pending: { icon: CircleDot, tint: color.muted },
	skipped: { icon: CircleMinus, tint: color.faint },
} as const;

/** Why GitHub would refuse a merge now; null when it would take it. */
function mergeRefusal(pull: PullRequestDetail) {
	if (pull.mergeable === false || pull.mergeableState === "dirty")
		return "Has conflicts";
	if (pull.mergeableState === "blocked") return "Blocked by branch rules";
	if (pull.mergeableState === "behind") return "Behind its base branch";
	return null;
}

export default function PullScreen() {
	const params = useLocalSearchParams<{ number: string; projectId: string }>();
	const number = Number(params.number);
	const project = useApp(({ projects }) =>
		projects.find(({ id }) => id === params.projectId),
	);
	const installationId = project?.installationId;
	const repositoryId = project?.repositoryId;
	const insets = useSafeAreaInsets();
	const [pull, setPull] = useState<PullRequestDetail | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const read = useCallback(async () => {
		if (!installationId || !repositoryId) return;
		setError(null);
		await getJson<PullRequestDetail>(PATH, {
			installationId,
			repositoryId,
			number,
		}).then(setPull, (cause) => setError(errorMessage(cause)));
	}, [installationId, repositoryId, number]);
	useEffect(() => void read(), [read]);

	const act = async (action: object) => {
		setBusy(true);
		setError(null);
		try {
			setPull(
				await postJson<PullRequestDetail>(PATH, {
					installationId,
					repositoryId,
					number,
					...action,
				}),
			);
			haptic("success");
			void readOpenPulls().catch(() => undefined);
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(false);
		}
	};

	const header = (
		<Stack.Screen
			options={{
				title: `#${params.number}`,
				headerRight: () =>
					pull ? (
						<IconButton
							icon={Globe}
							label="Open on GitHub"
							onPress={() => openLink(pull.url)}
						/>
					) : null,
			}}
		/>
	);
	if (!pull)
		return (
			<View style={styles.screen}>
				{header}
				{error ? (
					<Empty
						action={{ title: "Try again", onPress: () => void read() }}
						detail={error}
						title="Could not load"
					/>
				) : (
					<Loading />
				)}
			</View>
		);
	const refusal = mergeRefusal(pull);
	const failing = pull.checks.filter(({ state }) => state === "failed").length;
	return (
		<View style={styles.screen}>
			{header}
			<ScrollView
				contentContainerStyle={[styles.content, column]}
				testID="pull-screen"
			>
				<View style={styles.top}>
					<Txt selectable size="title" tone="strong">
						{pull.title}
					</Txt>
					<Txt size="small" tone="muted">
						{pull.author} · {pull.head} → {pull.base}
					</Txt>
				</View>
				{pull.body.trim() ? <Markdown text={pull.body} /> : null}
				{pull.checks.length ? (
					<View style={styles.group}>
						<Txt size="small" tone="secondary" weight="600">
							Checks
						</Txt>
						{pull.checks.map((check) => (
							<Check check={check} key={`${check.name}-${check.url}`} />
						))}
					</View>
				) : null}
				<View style={styles.group}>
					<View style={styles.files}>
						<Txt size="small" tone="secondary" weight="600">
							{pull.changedFiles} {pull.changedFiles === 1 ? "file" : "files"}
						</Txt>
						<Counts additions={pull.additions} deletions={pull.deletions} />
					</View>
					{pull.files.map((file) => (
						<FileDiff
							change={file}
							key={file.path}
							startsOpen={pull.files.length <= OPEN_AT_MOST}
						/>
					))}
				</View>
			</ScrollView>
			<View style={[styles.dock, { paddingBottom: insets.bottom + space.sm }]}>
				<View style={[styles.act, column]}>
					{error ? <ErrorNote message={error} /> : null}
					{pull.state === "open" ? (
						<Button
							busy={busy}
							disabled={refusal !== null}
							onPress={() =>
								confirm({
									title: `Merge #${pull.number} into ${pull.base}?`,
									detail: failing
										? `${failing} ${failing === 1 ? "check is" : "checks are"} failing.`
										: undefined,
									action: "Merge",
									onConfirm: () =>
										void act({ action: "merge", headSha: pull.headSha }),
								})
							}
							testID="merge"
							title={refusal ?? "Merge"}
						/>
					) : pull.state === "draft" ? (
						<Button
							busy={busy}
							kind="quiet"
							onPress={() => act({ action: "ready" })}
							title="Ready for review"
						/>
					) : (
						<Txt
							size="label"
							style={styles.done}
							tone={pull.state === "merged" ? "merged" : "muted"}
							weight="600"
						>
							{pull.state === "merged" ? "Merged" : "Closed"}
						</Txt>
					)}
				</View>
			</View>
		</View>
	);
}

function Check({ check }: { check: PullRequestCheck }) {
	const { icon, tint } = CHECK[check.state];
	const { url } = check;
	return (
		<Press
			accessibilityLabel={`${check.name}, ${check.state}`}
			onPress={url ? () => openLink(url) : undefined}
			style={styles.check}
		>
			<Icon of={icon} size={16} tint={tint} />
			<Txt numberOfLines={1} size="label" style={styles.grow}>
				{check.name}
			</Txt>
		</Press>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1 },
	content: { gap: space.xl, padding: space.lg, paddingBottom: space.xl },
	top: { gap: space.sm },
	group: { gap: space.md },
	files: { flexDirection: "row", gap: space.md },
	check: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm + 2,
		minHeight: 32,
	},
	grow: { flex: 1 },
	dock: {
		backgroundColor: color.background,
		borderTopColor: color.line,
		borderTopWidth: 1,
		paddingHorizontal: space.lg,
		paddingTop: space.sm,
	},
	act: { gap: space.sm },
	done: { padding: space.md, textAlign: "center" },
});
