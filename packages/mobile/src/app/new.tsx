import { router } from "expo-router";
import { Plus } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { projectColor } from "#/domain/sidebar-chats";
import { Sheet } from "@/components/sheet";
import { Icon, Press, Txt } from "@/components/ui";
import { projectName } from "@/lib/chats";
import { color, space } from "@/lib/theme";
import { useApp } from "@/stores/app";
import { newThread } from "@/stores/here";

/** Which project a new thread is for, or another one to add. */
export default function NewThreadSheet() {
	const projects = useApp((state) => state.projects);
	return (
		<Sheet title="New thread in">
			<View>
				{projects.map((project) => (
					<Press
						key={project.id}
						onPress={() => {
							router.back();
							newThread(project.id);
						}}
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
				<Press
					onPress={() => router.replace("/add-project")}
					style={styles.row}
					testID="add-project"
				>
					<Icon of={Plus} size={16} tint={color.muted} />
					<Txt size="row" tone="secondary">
						Add a project
					</Txt>
				</Press>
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
