import { router, useLocalSearchParams } from "expo-router";
import { ChevronDown, Globe, KeyRound, Wrench } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { DEFAULT_MACHINE_SIZE, machineSize } from "#/domain/machine-size";
import { MachineBox } from "@/components/machine-box";
import { showMenu } from "@/components/menu";
import { SettingRow } from "@/components/setting-row";
import { Empty, ErrorNote, Icon, Press, Toggle, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { projectName } from "@/lib/chats";
import { networkWord, setupWord } from "@/lib/project-settings";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { useApp } from "@/stores/app";
import { startingProject, useHere } from "@/stores/here";
import {
	readProjectSettings,
	saveDirectPush,
	useProjectSettings,
} from "@/stores/project-settings";

/** One cloud project: its secrets, its machines, and what agents may push. */
export default function ProjectScreen() {
	const params = useLocalSearchParams<{ projectId?: string }>();
	const insets = useSafeAreaInsets();
	const { projects: all, chats } = useApp();
	const last = useHere((state) => state.projectId);
	const projects = all.filter(({ computer }) => !computer);
	const [picked, setPicked] = useState(params.projectId);
	const project =
		projects.find(({ id }) => id === picked) ??
		startingProject(projects, chats, last);
	const projectId = project?.id ?? "";
	const settings = useProjectSettings(projectId);
	const [error, setError] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);
	const load = useCallback(async () => {
		if (!projectId) return;
		setError(null);
		await readProjectSettings(projectId).catch((cause) =>
			setError(errorMessage(cause)),
		);
	}, [projectId]);
	useEffect(() => void load(), [load]);
	if (!project)
		return (
			<Empty
				action={{
					title: "New project",
					onPress: () => router.push("/add-project"),
				}}
				title="No projects yet"
			/>
		);
	const size = project.machineSize ?? DEFAULT_MACHINE_SIZE;
	const open = (
		pathname: "/secrets" | "/network" | "/machine-setup" | "/project-machine",
	) => router.push({ pathname, params: { projectId } });
	return (
		<ScrollView
			contentContainerStyle={[
				styles.content,
				column,
				{ paddingBottom: insets.bottom + space.xl },
			]}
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
			testID="project-settings"
		>
			<Press
				accessibilityLabel={`Project: ${projectName(project)}`}
				disabled={projects.length < 2}
				onPress={() =>
					showMenu({
						items: projects.map((entry) => ({
							title: projectName(entry),
							onPress: () => setPicked(entry.id),
						})),
					})
				}
				quietlyDisabled
				testID="pick-project"
			>
				<View style={styles.name}>
					<Txt numberOfLines={1} size="title" style={styles.shrink}>
						{projectName(project)}
					</Txt>
					{projects.length > 1 ? (
						<Icon of={ChevronDown} size={18} tint={color.muted} />
					) : null}
				</View>
				<Txt numberOfLines={1} size="small" tone="muted">
					{project.fullName} · {project.branch}
				</Txt>
			</Press>
			{error ? <ErrorNote message={error} /> : null}
			<View>
				<SettingRow
					icon={KeyRound}
					onPress={() => open("/secrets")}
					testID="project-secrets"
					title="Secrets"
					value={settings.secrets ? String(settings.secrets.length) : ""}
				/>
				<SettingRow
					drawing={<MachineBox close of={size} size={22} />}
					onPress={() => open("/project-machine")}
					title="Machine size"
					value={machineSize(size).name}
				/>
				<SettingRow
					icon={Globe}
					onPress={() => open("/network")}
					title="Internet access"
					value={networkWord(settings.network)}
				/>
				<SettingRow
					icon={Wrench}
					onPress={() => open("/machine-setup")}
					title="Machine setup"
					value={setupWord(settings.setup)}
				/>
			</View>
			{settings.directPush === undefined ? null : (
				<View style={styles.switch}>
					<View style={styles.grow}>
						<Txt size="row">
							Allow pushes to {project.branch} without asking
						</Txt>
						<Txt size="small" tone="muted">
							Off: the agent asks first.
						</Txt>
					</View>
					<Toggle
						label={`Allow pushes to ${project.branch} without asking`}
						on={settings.directPush}
						onChange={(allowed) => {
							setError(null);
							void saveDirectPush(projectId, allowed).catch((cause) =>
								setError(errorMessage(cause)),
							);
						}}
						testID="direct-push"
					/>
				</View>
			)}
		</ScrollView>
	);
}

const styles = StyleSheet.create({
	content: { gap: space.lg, paddingHorizontal: space.lg, paddingTop: space.sm },
	name: { alignItems: "center", flexDirection: "row", gap: 6 },
	shrink: { flexShrink: 1 },
	switch: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 60,
	},
	grow: { flex: 1 },
});
