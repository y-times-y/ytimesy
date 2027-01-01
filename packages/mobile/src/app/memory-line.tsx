import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { MEMORY_EDIT_TEXT_MAX } from "#/domain/memory-edit";
import { memoryRows } from "#/domain/memory-overview";
import { memoryToday } from "#/domain/memory-repo";
import { ChoiceRow } from "@/components/choice-row";
import { Field } from "@/components/field";
import { confirm } from "@/components/menu";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Toggle, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { memoryChoices } from "@/lib/memory";
import { space } from "@/lib/theme";
import { useApp } from "@/stores/app";
import { editMemory, useMemory } from "@/stores/memory";

/** One memory: its words, where it applies, and whether it is always used. */
export default function MemoryLineSheet() {
	const { path, line } = useLocalSearchParams<{
		path?: string;
		line?: string;
	}>();
	const projects = useApp((state) => state.projects);
	const files = useMemory((state) => state.files) ?? {};
	// As it was when opened: a later read may move the lines under it.
	const [row] = useState(() =>
		memoryRows(files, memoryToday()).find(
			(entry) => entry.path === path && entry.line === Number(line),
		),
	);
	const [text, setText] = useState(row?.text ?? "");
	const [project, setProject] = useState<string | null>(row?.project ?? null);
	const [always, setAlways] = useState(row?.rule ?? false);
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const choices = memoryChoices(files, projects);
	const ref = row && { path: row.path, line: row.line, text: row.text };
	const changed =
		!row ||
		text.trim() !== row.text ||
		project !== (row.project ?? null) ||
		always !== row.rule;

	const save = async (edit: Parameters<typeof editMemory>[0]) => {
		setBusy(true);
		setError(null);
		try {
			await editMemory(edit);
			haptic("success");
			router.back();
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
			setBusy(false);
		}
	};
	return (
		<Sheet testID="memory-line" title={row ? "Memory" : "New memory"} typing>
			<Field
				accessibilityLabel="Memory"
				autoCapitalize="sentences"
				autoCorrect
				autoFocus={!row}
				editable={!busy}
				maxLength={MEMORY_EDIT_TEXT_MAX}
				multiline
				onChangeText={setText}
				placeholder="Use pnpm, not npm"
				spellCheck
				style={styles.long}
				value={text}
			/>
			<View style={styles.group}>
				<Txt size="small" tone="secondary" weight="600">
					Applies to
				</Txt>
				<ChoiceRow choices={choices} onChange={setProject} value={project} />
			</View>
			<View style={styles.switch}>
				<Txt size="row" style={styles.grow}>
					Always use
				</Txt>
				<Toggle
					label="Always use"
					on={always}
					onChange={setAlways}
					testID="memory-always"
				/>
			</View>
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy}
				disabled={!text.trim() || !changed}
				onPress={() =>
					void save(
						ref
							? {
									op: "update",
									ref,
									...(text.trim() === ref.text ? {} : { text }),
									...(project === (row?.project ?? null) ? {} : { project }),
									always,
								}
							: { op: "add", text, project, always },
					)
				}
				testID="save-memory"
				title="Save"
			/>
			{ref ? (
				<Button
					disabled={busy}
					kind="danger"
					onPress={() =>
						confirm({
							title: "Forget this?",
							action: "Forget",
							danger: true,
							onConfirm: () => void save({ op: "delete", ref }),
						})
					}
					testID="forget"
					title="Forget"
				/>
			) : null}
		</Sheet>
	);
}

const styles = StyleSheet.create({
	long: {
		maxHeight: 220,
		minHeight: 96,
		paddingVertical: space.md,
		textAlignVertical: "top",
	},
	group: { gap: space.sm },
	switch: { alignItems: "center", flexDirection: "row", minHeight: 48 },
	grow: { flex: 1 },
});
