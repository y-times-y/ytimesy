import { router, useLocalSearchParams } from "expo-router";
import { Check, Plus, Zap } from "lucide-react-native";
import { useState } from "react";
import { ScrollView, StyleSheet, Switch, View } from "react-native";
import Animated, { FadeIn, LinearTransition } from "react-native-reanimated";
import { useStore } from "zustand";
import { contextWindowLabel } from "#/domain/context-window-option";
import type { ListedModel } from "#/domain/listed-model";
import { Field } from "@/components/field";
import { LevelSlider } from "@/components/level-slider";
import { Mark } from "@/components/marks";
import { Sheet } from "@/components/sheet";
import { Icon, Press, Txt } from "@/components/ui";
import { UsageBars } from "@/components/usage-bars";
import { haptic } from "@/lib/haptics";
import {
	levelOf,
	type ModelSection,
	markOf,
	offersFast,
	searchModels,
} from "@/lib/models";
import { color, radius, space } from "@/lib/theme";
import { chatFor } from "@/stores/chat";

/** Fewer than this and looking is quicker than typing. */
const SEARCH_FROM = 9;
const MOVE_MS = 180;
/** The sources that are plans, and so have limits to show. */
const PLANS = { chatgpt: "codex", claude: "claude", grok: "grok" } as const;

/** The model, how hard it thinks and how fast it runs, for the next message. */
export default function ModelsSheet() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
	}>();
	const chat = chatFor(projectId, chatId || null);
	const state = useStore(chat.store);
	const selected = chat.selectedModel();
	const sections: readonly ModelSection[] = state.sections.length
		? state.sections
		: state.models.length
			? [
					{
						id: "chat",
						title: "Models",
						caption: "",
						mark: "openai",
						models: state.models,
					},
				]
			: [];
	const home = sections.find(({ models }) =>
		models.some(({ id }) => id === selected?.id),
	);
	/** The source being looked at; the chosen model's until another is tapped. */
	const [source, setSource] = useState<string | null>(null);
	const [query, setQuery] = useState("");
	const open =
		sections.find(({ id }) => id === source) ?? home ?? sections[0] ?? null;
	const searching = query.trim().length > 0;
	const shown = searching
		? searchModels(sections, query)
		: (open?.models ?? []).map((model) => ({ section: open, model }));
	const levels = selected?.reasoning?.levels ?? [];
	const fast = selected ? offersFast(selected) : false;
	const count = sections.reduce((sum, { models }) => sum + models.length, 0);

	const row = (model: ListedModel, section: ModelSection | null) => {
		const on = model.id === selected?.id;
		const about = [
			searching && section ? section.title : null,
			searching && section ? section.caption : null,
			model.contextCapacity
				? `${contextWindowLabel(model.contextCapacity)} context`
				: null,
			model.notice,
		].filter(Boolean);
		return (
			<Animated.View
				key={model.id}
				layout={LinearTransition.duration(MOVE_MS)}
				style={[styles.card, on ? styles.on : null]}
			>
				<Press
					accessibilityLabel={model.label}
					accessibilityState={{ selected: on }}
					onPress={() => {
						if (on) return;
						haptic("select");
						chat.pickModel(model.id);
					}}
					style={styles.model}
					testID={`model-${model.id}`}
				>
					<Mark
						of={section?.mark ?? markOf(model)}
						size={20}
						tint={on ? color.strong : color.secondary}
					/>
					<View style={styles.grow}>
						<Txt
							numberOfLines={1}
							size="row"
							tone={on ? "strong" : "text"}
							weight={on ? "600" : undefined}
						>
							{model.label}
						</Txt>
						{about.length ? (
							<Txt numberOfLines={2} size="small" tone="muted">
								{about.join(" · ")}
							</Txt>
						) : null}
					</View>
					{on ? <Icon of={Check} tint={color.strong} /> : null}
				</Press>
				{on && (levels.length > 1 || fast) ? (
					<Animated.View
						entering={FadeIn.duration(MOVE_MS)}
						style={styles.settings}
					>
						{levels.length > 1 ? (
							<LevelSlider
								levels={levels}
								onPick={chat.pickLevel}
								value={levelOf(selected, state.levelId)?.id}
							/>
						) : null}
						{fast ? (
							<View style={styles.fast}>
								<Icon of={Zap} />
								<Txt size="label" style={styles.grow} tone="secondary">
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
					</Animated.View>
				) : null}
			</Animated.View>
		);
	};

	return (
		<Sheet testID="models-sheet" title="Model" typing>
			{count >= SEARCH_FROM ? (
				<Field
					accessibilityLabel="Search models"
					onChangeText={setQuery}
					placeholder="Search models"
					returnKeyType="search"
					value={query}
				/>
			) : null}
			{sections.length > 1 && !searching ? (
				<ScrollView
					contentContainerStyle={styles.sources}
					horizontal
					showsHorizontalScrollIndicator={false}
					style={styles.rail}
				>
					{sections.map((section) => {
						const on = section.id === open?.id;
						return (
							<Press
								accessibilityLabel={`${section.title}, ${section.caption}`}
								accessibilityState={{ selected: on }}
								key={section.id}
								onPress={() => {
									haptic("select");
									setSource(section.id);
								}}
								style={[styles.source, on ? styles.sourceOn : null]}
								testID={`source-${section.id}`}
							>
								<Mark
									of={section.mark}
									size={17}
									tint={on ? color.strong : color.secondary}
								/>
								<Txt
									size="label"
									tone={on ? "strong" : "secondary"}
									weight="500"
								>
									{section.title}
								</Txt>
							</Press>
						);
					})}
				</ScrollView>
			) : null}
			<View>
				{open?.caption && !searching ? (
					<Txt size="small" style={styles.caption} tone="muted">
						{open.caption}
					</Txt>
				) : null}
				{!searching && open && open.id in PLANS ? (
					<UsageBars
						key={open.id}
						provider={PLANS[open.id as keyof typeof PLANS]}
						style={styles.usage}
					/>
				) : null}
				{shown.map(({ model, section }) => row(model, section))}
				{searching && !shown.length ? (
					<Txt size="label" tone="muted">
						No models match.
					</Txt>
				) : null}
			</View>
			{chat.place() ? null : (
				<Press
					onPress={() => router.replace("/plans")}
					style={styles.connect}
					testID="connect-plan"
				>
					<Icon of={Plus} size={20} tint={color.muted} />
					<Txt size="row" tone="secondary">
						Connect a plan
					</Txt>
				</Press>
			)}
		</Sheet>
	);
}

const styles = StyleSheet.create({
	settings: {
		borderTopColor: color.line,
		borderTopWidth: 1,
		gap: space.xs,
		marginHorizontal: space.md,
		paddingBottom: space.sm,
		paddingTop: space.md,
	},
	fast: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		minHeight: 40,
	},
	rail: { marginHorizontal: -space.lg },
	sources: { gap: space.sm, paddingHorizontal: space.lg },
	source: {
		alignItems: "center",
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: 20,
		borderWidth: 1,
		flexDirection: "row",
		gap: space.sm,
		height: 40,
		paddingHorizontal: space.md + 2,
	},
	sourceOn: { backgroundColor: color.selected, borderColor: color.faint },
	caption: { paddingBottom: space.xs },
	usage: { paddingBottom: space.sm },
	card: {
		borderCurve: "continuous",
		borderRadius: radius.lg,
		marginHorizontal: -space.md,
	},
	on: { backgroundColor: color.raised },
	model: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 56,
		paddingHorizontal: space.md,
		paddingVertical: space.sm,
	},
	connect: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 48,
	},
	grow: { flex: 1 },
});
