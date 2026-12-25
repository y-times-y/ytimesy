import { router } from "expo-router";
import { StyleSheet, View } from "react-native";
import { projectColor } from "#/domain/sidebar-chats";
import { Sheet } from "@/components/sheet";
import { Press, Txt } from "@/components/ui";
import { projectName } from "@/lib/chats";
import { space } from "@/lib/theme";
import { useApp } from "@/stores/app";

/** Which project a new thread is for, when there are several. */
export default function NewThreadSheet() {
	const projects = useApp((state) => state.projects);
	return (
		<Sheet title="New thread in">
			<View>
				{projects.map((project) => (
					<Press
						key={project.id}
						onPress={() =>
							router.replace({
								pathname: "/chat/[id]",
								params: { id: "new", projectId: project.id },
							})
						}
						style={styles.row}
						testID={`new-in-${project.id}`}
					>
						<View
							style={[
								styles.dot,
								{ backgroundColor: projectColor(project.id) },
							]}
						/>
						<View style={styles.names}>
							<Txt numberOfLines={1} size="row">
								{projectName(project)}
							</Txt>
							<Txt numberOfLines={1} size="small" tone="muted">
								{project.fullName}
							</Txt>
						</View>
					</Press>
				))}
			</View>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 60,
	},
	dot: { borderRadius: 5, height: 9, width: 9 },
	names: { flex: 1, gap: 2 },
});
