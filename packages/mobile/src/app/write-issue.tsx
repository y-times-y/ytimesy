import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet } from "react-native";
import { ChoiceRow } from "@/components/choice-row";
import { Field } from "@/components/field";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { projectName } from "@/lib/chats";
import { haptic } from "@/lib/haptics";
import { space } from "@/lib/theme";
import { useApp } from "@/stores/app";
import { startingProject, useHere } from "@/stores/here";
import { withIssues, writeIssue } from "@/stores/issues";

/** A new issue, or with a number a comment on that one. */
export default function WriteIssueSheet() {
	const params = useLocalSearchParams<{
		projectId?: string;
		number?: string;
	}>();
	const number = params.number ? Number(params.number) : null;
	const { projects: all, chats } = useApp();
	const last = useHere((state) => state.projectId);
	const projects = withIssues(all);
	const [projectId, setProjectId] = useState(
		() => params.projectId ?? startingProject(projects, chats, last)?.id ?? "",
	);
	const project = projects.find(({ id }) => id === projectId);
	const [title, setTitle] = useState("");
	const [body, setBody] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const save = async () => {
		if (!project) return;
		setBusy(true);
		setError(null);
		try {
			if (number !== null) {
				await writeIssue(project, {
					action: "comment",
					number,
					body: body.trim(),
				});
				router.back();
			} else {
				const made = await writeIssue(project, {
					action: "create",
					title: title.trim(),
					body: body.trim(),
					labels: [],
					assignees: [],
				});
				router.replace({
					pathname: "/issue/[number]",
					params: { number: String(made.number), projectId: project.id },
				});
			}
			haptic("success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
			setBusy(false);
		}
	};
	return (
		<Sheet
			testID="write-issue"
			title={number === null ? "New issue" : `Comment on #${number}`}
			typing
		>
			{number === null && projects.length > 1 ? (
				<ChoiceRow
					choices={projects.map((entry) => ({
						value: entry.id,
						label: projectName(entry),
					}))}
					onChange={setProjectId}
					value={projectId}
				/>
			) : null}
			{number === null ? (
				<Field
					accessibilityLabel="Title"
					autoCapitalize="sentences"
					autoCorrect
					autoFocus
					editable={!busy}
					onChangeText={setTitle}
					placeholder="Title"
					spellCheck
					value={title}
				/>
			) : null}
			<Field
				accessibilityLabel={number === null ? "Description" : "Comment"}
				autoCapitalize="sentences"
				autoCorrect
				autoFocus={number !== null}
				editable={!busy}
				multiline
				onChangeText={setBody}
				placeholder={number === null ? "Description" : "Comment"}
				spellCheck
				style={styles.long}
				value={body}
			/>
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy}
				disabled={!project || !(number === null ? title : body).trim()}
				onPress={() => void save()}
				testID="save-issue"
				title={number === null ? "Create issue" : "Comment"}
			/>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	long: {
		maxHeight: 220,
		minHeight: 120,
		paddingVertical: space.md,
		textAlignVertical: "top",
	},
});
