import { router, useLocalSearchParams } from "expo-router";
import { Check, Plus, Zap } from "lucide-react-native";
import { StyleSheet, Switch, View } from "react-native";
import { useStore } from "zustand";
import { Sheet } from "@/components/sheet";
import { Icon, Press, Txt } from "@/components/ui";
import { haptic } from "@/lib/haptics";
import { offersFast } from "@/lib/models";
import { color, radius, space } from "@/lib/theme";
import { chatFor } from "@/stores/chat";

/** The model, how hard it thinks and how fast it runs, for the next message. */
export default function ModelsSheet() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
	}>();
	const chat = chatFor(projectId, chatId || null);
	const state = useStore(chat.store);
	const selected = chat.selectedModel();
	const levels = selected?.reasoning?.levels ?? [];
	const level = state.levelId ?? selected?.reasoning?.defaultLevelId;
	const sections = state.sections.length
		? state.sections
		: state.models.length
			? [{ id: "chat", title: "Models", caption: "", models: state.models }]
			: [];
	return (
		<Sheet testID="models-sheet" title="Model">
			{levels.length > 1 ? (
				<View style={styles.group}>
					<Txt size="small" tone="muted">
						Reasoning
					</Txt>
					<View style={styles.levels}>
						{levels.map(({ id, label }) => (
							<Press
								accessibilityState={{ selected: id === level }}
								key={id}
								onPress={() => {
									haptic("select");
									chat.pickLevel(id);
								}}
								style={[styles.level, id === level ? styles.levelOn : null]}
								testID={`level-${id}`}
							>
								<Txt
									numberOfLines={1}
									size="small"
									tone={id === level ? "strong" : "secondary"}
									weight="500"
								>
									{label}
								</Txt>
							</Press>
						))}
					</View>
				</View>
			) : null}
			{selected && offersFast(selected) ? (
				<View style={styles.row}>
					<Icon of={Zap} />
					<Txt size="row" style={styles.grow}>
						Fast
					</Txt>
					<Switch
						accessibilityLabel="Fast"
						onValueChange={chat.setFast}
						thumbColor={color.strong}
						trackColor={{ false: color.bubble, true: color.attention }}
						value={state.fast}
					/>
				</View>
			) : null}
			{sections.map((section) => (
				<View key={section.id} style={styles.group}>
					<View style={styles.heading}>
						<Txt size="small" tone="secondary" weight="600">
							{section.title}
						</Txt>
						<Txt size="small" tone="muted">
							{section.caption}
						</Txt>
					</View>
					{section.models.map((model) => {
						const on = model.id === selected?.id;
						return (
							<Press
								accessibilityState={{ selected: on }}
								key={model.id}
								onPress={() => {
									haptic("select");
									chat.pickModel(model.id);
								}}
								style={styles.row}
								testID={`model-${model.id}`}
							>
								<View style={styles.grow}>
									<Txt
										numberOfLines={1}
										size="row"
										tone={on ? "strong" : "text"}
										weight={on ? "600" : undefined}
									>
										{model.label}
									</Txt>
									{model.notice ? (
										<Txt numberOfLines={2} size="small" tone="muted">
											{model.notice}
										</Txt>
									) : null}
								</View>
								{on ? <Icon of={Check} tint={color.strong} /> : null}
							</Press>
						);
					})}
				</View>
			))}
			<Press
				onPress={() => router.replace("/plans")}
				style={styles.row}
				testID="connect-plan"
			>
				<Icon of={Plus} tint={color.muted} />
				<Txt size="row" tone="secondary">
					Connect a plan
				</Txt>
			</Press>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	group: { gap: space.sm },
	heading: { flexDirection: "row", gap: space.sm },
	levels: { flexDirection: "row", flexWrap: "wrap", gap: space.sm },
	level: {
		alignItems: "center",
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		flexGrow: 1,
		justifyContent: "center",
		minHeight: 42,
		paddingHorizontal: space.md,
	},
	levelOn: { backgroundColor: color.selected, borderColor: color.faint },
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 48,
	},
	grow: { flex: 1 },
});
