import { CircleCheck, CircleX } from "lucide-react-native";
import { type ReactNode, useState } from "react";
import { StyleSheet, View } from "react-native";
import type {
	PullRequestComment,
	PullRequestThreadEntry,
} from "#/domain/pull-request-review";
import { compactRelativeAge } from "#/domain/sidebar-chats";
import { color, mono, radius, space } from "@/lib/theme";
import { diffLines } from "@/lib/timeline";
import { Code } from "./code";
import { Markdown } from "./markdown";
import { Avatar } from "./pull-marks";
import { Icon, Press, Txt } from "./ui";

const LONG = 1_500;
/** Lines of code shown above a comment made on them. */
const AROUND = 4;

/** Something long, its start shown until asked for the rest. */
export function Clipped({
	long,
	children,
}: {
	long: boolean;
	children: ReactNode;
}) {
	const [all, setAll] = useState(!long);
	if (all) return children;
	return (
		<View>
			<View style={styles.clip}>{children}</View>
			<Press onPress={() => setAll(true)} style={styles.link}>
				<Txt size="small" tone="link" weight="500">
					Show more
				</Txt>
			</Press>
		</View>
	);
}

const VERDICT = {
	APPROVED: { text: "approved", icon: CircleCheck, tint: color.success },
	CHANGES_REQUESTED: {
		text: "asked for changes",
		icon: CircleX,
		tint: color.failure,
	},
} as const;

function Said({ comment }: { comment: PullRequestComment }) {
	const verdict = VERDICT[comment.reviewState as keyof typeof VERDICT];
	return (
		<View style={styles.said}>
			<View style={styles.who}>
				<Avatar person={comment.author} />
				<Txt numberOfLines={1} size="small" style={styles.shrink} tone="muted">
					<Txt size="small" tone="text" weight="600">
						{comment.author.login}
					</Txt>
					{verdict ? ` ${verdict.text}` : ""} ·{" "}
					{compactRelativeAge(comment.createdAt)}
				</Txt>
				{verdict ? (
					<Icon of={verdict.icon} size={15} tint={verdict.tint} />
				) : null}
			</View>
			<Clipped long={comment.body.length > LONG}>
				<Markdown text={comment.body} />
			</Clipped>
		</View>
	);
}

/** One entry of a pull request's conversation: a comment, a review, or a thread on a line. */
export function PullComment({
	entry,
	onReply,
	onResolve,
}: {
	entry: PullRequestThreadEntry;
	onReply: () => void;
	onResolve?: () => void;
}) {
	const resolved = entry.thread?.resolved ?? false;
	const [open, setOpen] = useState(!resolved);
	if (entry.kind !== "inline")
		return (
			<View style={styles.entry}>
				<Said comment={entry} />
			</View>
		);
	const lines = diffLines(`@@ -1 +1 @@\n${entry.diffHunk ?? ""}`)
		.filter(({ kind }) => kind !== "hunk")
		.slice(-AROUND);
	const language = entry.path?.split(".").pop() ?? "";
	return (
		<View style={styles.thread}>
			<Press
				accessibilityState={{ expanded: open }}
				onPress={() => setOpen(!open)}
				sink={1}
				style={styles.where}
			>
				<Txt
					ellipsizeMode="head"
					numberOfLines={1}
					size="tiny"
					style={styles.path}
					tone="secondary"
				>
					{entry.path}
					{entry.line ? `:${entry.line}` : ""}
				</Txt>
				{resolved ? (
					<Txt size="tiny" tone="muted">
						Resolved
					</Txt>
				) : null}
			</Press>
			{open ? (
				<>
					{lines.length ? (
						<View style={styles.code}>
							{lines.map((line, index) => (
								<View
									// biome-ignore lint/suspicious/noArrayIndexKey: these lines do not move
									key={index}
									style={[
										styles.codeLine,
										line.kind === "added" ? styles.added : null,
										line.kind === "removed" ? styles.removed : null,
									]}
								>
									<Txt numberOfLines={1} size="code" tone="faint">
										<Code language={language} text={line.text || " "} />
									</Txt>
								</View>
							))}
						</View>
					) : null}
					<View style={styles.talk}>
						<Said comment={entry} />
						{entry.replies.map((reply) => (
							<Said comment={reply} key={reply.id} />
						))}
						<View style={styles.links}>
							<Press onPress={onReply} style={styles.link}>
								<Txt size="small" tone="link" weight="500">
									Reply
								</Txt>
							</Press>
							{onResolve ? (
								<Press onPress={onResolve} style={styles.link}>
									<Txt size="small" tone="secondary" weight="500">
										{resolved ? "Unresolve" : "Resolve"}
									</Txt>
								</Press>
							) : null}
						</View>
					</View>
				</>
			) : null}
		</View>
	);
}

const styles = StyleSheet.create({
	clip: { maxHeight: 260, overflow: "hidden" },
	link: { justifyContent: "center", minHeight: 36 },
	entry: {
		borderTopColor: color.line,
		borderTopWidth: 1,
		paddingTop: space.lg,
	},
	said: { gap: space.sm },
	who: { alignItems: "center", flexDirection: "row", gap: space.sm },
	shrink: { flexShrink: 1 },
	thread: {
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		overflow: "hidden",
	},
	where: {
		alignItems: "center",
		backgroundColor: color.surface,
		flexDirection: "row",
		gap: space.sm,
		minHeight: 38,
		paddingHorizontal: space.md,
	},
	path: { flex: 1, fontFamily: mono },
	code: {
		backgroundColor: color.code,
		borderBottomWidth: 1,
		borderColor: color.line,
		borderTopWidth: 1,
		paddingVertical: space.xs,
	},
	codeLine: { paddingHorizontal: space.md },
	added: { backgroundColor: color.addedLine },
	removed: { backgroundColor: color.removedLine },
	talk: { gap: space.lg, padding: space.md, paddingBottom: space.xs },
	links: { flexDirection: "row", gap: space.lg },
});
