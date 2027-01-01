import { router, useLocalSearchParams } from "expo-router";
import { X } from "lucide-react-native";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import type {
	PullRequestWriteAction,
	ReviewEvent,
	ReviewLineComment,
} from "#/domain/github-write";
import { ChoiceRow } from "@/components/choice-row";
import { Code } from "@/components/code";
import { Field } from "@/components/field";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, IconButton, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, mono, radius, space } from "@/lib/theme";
import { useApp } from "@/stores/app";
import {
	addToReview,
	dropDraft,
	pullKey,
	removeFromReview,
	usePulls,
	writePull,
} from "@/stores/pulls";

const VERDICTS = [
	{ value: "APPROVE", label: "Approve" },
	{ value: "REQUEST_CHANGES", label: "Request changes" },
	{ value: "COMMENT", label: "Comment" },
] as const satisfies readonly { value: ReviewEvent; label: string }[];

/** A comment, a reply, a line's comment, or the review that ends with a verdict. */
export default function WritePullSheet() {
	const params = useLocalSearchParams<{
		projectId: string;
		number: string;
		review?: string;
		reply?: string;
		path?: string;
		line?: string;
		side?: "LEFT" | "RIGHT";
		code?: string;
	}>();
	const number = Number(params.number);
	const key = pullKey(params.projectId, number);
	const project = useApp(({ projects }) =>
		projects.find(({ id }) => id === params.projectId),
	);
	const pull = usePulls(({ details }) => details[key]);
	const draft = usePulls(({ drafts }) => drafts[key]);
	const pending = draft?.comments ?? [];
	// GitHub lets no one judge their own pull request.
	const own = pull?.viewer?.toLowerCase() === pull?.author.toLowerCase();
	const reviewing = Boolean(params.review) && (!own || pending.length > 0);
	const [event, setEvent] = useState<ReviewEvent>(own ? "COMMENT" : "APPROVE");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);
	const text = body.trim();
	const moved = Boolean(
		pending.length && pull && draft && draft.headSha !== pull.headSha,
	);

	const send = async (name: string, action: PullRequestWriteAction) => {
		if (!project) return;
		setBusy(name);
		setError(null);
		try {
			await writePull(project, number, action);
			haptic("success");
			router.back();
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
			setBusy(null);
		}
	};
	const field = (placeholder: string, autoFocus: boolean) => (
		<Field
			accessibilityLabel={placeholder}
			autoCapitalize="sentences"
			autoCorrect
			autoFocus={autoFocus}
			editable={!busy}
			multiline
			onChangeText={setBody}
			placeholder={placeholder}
			spellCheck
			style={styles.long}
			value={body}
		/>
	);

	if (params.path && pull) {
		const comment: ReviewLineComment = {
			path: params.path,
			line: Number(params.line),
			side: params.side ?? "RIGHT",
			body: text,
		};
		return (
			<Sheet
				testID="write-pull"
				title={`${params.path.split("/").at(-1)}:${params.line}`}
				typing
			>
				<View style={styles.code}>
					<Txt numberOfLines={3} size="code" tone="faint">
						<Code
							language={params.path.split(".").pop() ?? ""}
							text={params.code?.trim() || " "}
						/>
					</Txt>
				</View>
				{field("Comment", true)}
				{error ? <ErrorNote message={error} /> : null}
				<View style={styles.buttons}>
					<Button
						busy={busy === "now"}
						disabled={!text || busy !== null}
						kind="quiet"
						onPress={() =>
							void send("now", {
								action: "line-comment",
								headSha: pull.headSha,
								...comment,
							})
						}
						style={styles.grow}
						testID="comment-now"
						title="Comment now"
					/>
					<Button
						disabled={!text || busy !== null}
						onPress={() => {
							addToReview(key, pull.headSha, comment);
							haptic("success");
							router.back();
						}}
						style={styles.grow}
						testID="add-to-review"
						title="Add to review"
					/>
				</View>
			</Sheet>
		);
	}
	if (!reviewing)
		return (
			<Sheet
				testID="write-pull"
				title={params.reply ? "Reply" : `Comment on #${number}`}
				typing
			>
				{field(params.reply ? "Reply" : "Comment", true)}
				{error ? <ErrorNote message={error} /> : null}
				<Button
					busy={busy !== null}
					disabled={!text}
					onPress={() =>
						void send(
							"send",
							params.reply
								? {
										action: "reply",
										commentId: Number(params.reply),
										body: text,
									}
								: { action: "comment", body: text },
						)
					}
					testID="save-pull"
					title={params.reply ? "Reply" : "Comment"}
				/>
			</Sheet>
		);
	const empty =
		event === "REQUEST_CHANGES"
			? !text
			: event === "COMMENT" && !text && !pending.length;
	return (
		<Sheet testID="write-pull" title={`Review #${number}`} typing>
			{own ? null : (
				<ChoiceRow choices={VERDICTS} onChange={setEvent} value={event} />
			)}
			{field(
				event === "REQUEST_CHANGES" ? "What should change?" : "Summary",
				false,
			)}
			{pending.map((comment) => (
				<View
					key={`${comment.path}:${comment.side}:${comment.line}:${comment.body}`}
					style={styles.pending}
				>
					<View style={styles.grow}>
						<Txt
							ellipsizeMode="head"
							numberOfLines={1}
							size="tiny"
							style={styles.path}
							tone="muted"
						>
							{comment.path}:{comment.line}
						</Txt>
						<Txt numberOfLines={2} size="label">
							{comment.body}
						</Txt>
					</View>
					<IconButton
						disabled={busy !== null}
						icon={X}
						label="Remove comment"
						onPress={() => removeFromReview(key, comment)}
						size={17}
						tint={color.muted}
					/>
				</View>
			))}
			{moved ? (
				<View style={styles.moved}>
					<ErrorNote message="New commits arrived, so these comments no longer fit their lines." />
					<Button
						kind="quiet"
						onPress={() => dropDraft(key)}
						title="Remove the comments"
					/>
				</View>
			) : null}
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy !== null}
				disabled={empty || moved || !pull}
				onPress={() =>
					pull &&
					void send("send", {
						action: "review",
						event,
						body: text,
						headSha: pull.headSha,
						comments: pending,
					})
				}
				testID="save-pull"
				title={
					VERDICTS.find(({ value }) => value === event)?.label ?? "Comment"
				}
			/>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	long: {
		maxHeight: 220,
		minHeight: 110,
		paddingVertical: space.md,
		textAlignVertical: "top",
	},
	code: {
		backgroundColor: color.code,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.sm,
		borderWidth: 1,
		padding: space.md,
	},
	buttons: { flexDirection: "row", gap: space.sm },
	grow: { flex: 1 },
	pending: {
		alignItems: "center",
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		flexDirection: "row",
		gap: space.sm,
		paddingLeft: space.md,
		paddingRight: space.xs,
		paddingVertical: space.sm,
	},
	path: { fontFamily: mono },
	moved: { gap: space.sm },
});
