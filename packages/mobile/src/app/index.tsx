import { router, useFocusEffect } from "expo-router";
import {
	type ComponentRef,
	useCallback,
	useEffect,
	useRef,
	useState,
} from "react";
import {
	BackHandler,
	StyleSheet,
	type TextInput,
	useWindowDimensions,
	View,
} from "react-native";
import DrawerLayout, {
	DrawerKeyboardDismissMode,
	DrawerLockMode,
	DrawerType,
} from "react-native-gesture-handler/ReanimatedDrawerLayout";
import { Bar, SidebarProgress } from "@/components/bar";
import { ChatView } from "@/components/chat-view";
import { Sidebar } from "@/components/sidebar";
import { Empty, Loading } from "@/components/ui";
import { showApp } from "@/lib/splash";
import { color } from "@/lib/theme";
import { isWide, SIDE_WIDTH } from "@/lib/wide";
import { refresh, useApp } from "@/stores/app";
import { sidebar, startingProject, useHere } from "@/stores/here";

/** Always in a thread: a new one at first. The others are in the sidebar. */
export default function HomeScreen() {
	const { width, height } = useWindowDimensions();
	const wide = isWide(width, height);
	const [open, setOpen] = useState(false);
	const search = useRef<ComponentRef<typeof TextInput>>(null);
	useEffect(showApp, []);
	// Beside the thread now: the one that slides is put away.
	useEffect(() => {
		if (wide) sidebar.current?.closeDrawer();
	}, [wide]);
	// Only in front: a sheet over the sidebar closes itself first.
	useFocusEffect(
		useCallback(() => {
			if (!open) return;
			const back = BackHandler.addEventListener("hardwareBackPress", () => {
				sidebar.current?.closeDrawer();
				return true;
			});
			return () => back.remove();
		}, [open]),
	);
	// The thread keeps its place in the tree, so a window that changes size
	// (a split, a phone that unfolds) keeps what was open and typed.
	return (
		<View style={styles.sides}>
			{wide ? (
				<View style={styles.side} testID="side">
					<Sidebar search={search} />
				</View>
			) : null}
			<View key="thread" style={styles.screen}>
				<DrawerLayout
					drawerLockMode={
						wide ? DrawerLockMode.LOCKED_CLOSED : DrawerLockMode.UNLOCKED
					}
					drawerBackgroundColor={color.background}
					drawerType={DrawerType.SLIDE}
					drawerWidth={Math.min(width * 0.86, 360)}
					// A swipe opens it from anywhere: Android keeps the edge for Back.
					edgeWidth={width}
					keyboardDismissMode={DrawerKeyboardDismissMode.ON_DRAG}
					// Code and tables scroll sideways first: they start sooner than this.
					minSwipeDistance={20}
					onDrawerClose={() => {
						setOpen(false);
						search.current?.blur();
					}}
					onDrawerOpen={() => setOpen(true)}
					// The page's own colour: the thread fades, and its strip has no edges.
					overlayColor="rgba(10,10,10,0.6)"
					ref={sidebar}
					renderNavigationView={() =>
						wide ? null : <Sidebar search={search} />
					}
				>
					{(progress) => (
						<SidebarProgress value={progress ?? null}>
							<Current />
						</SidebarProgress>
					)}
				</DrawerLayout>
			</View>
		</View>
	);
}

function Current() {
	const { projects, chats, loaded, error } = useApp();
	const { projectId, chatId, opened, typing } = useHere();
	const project = startingProject(projects, chats, projectId);
	if (project)
		return (
			<ChatView
				autoFocus={typing}
				chatId={project.id === projectId ? chatId : null}
				key={`${project.id}-${opened}`}
				projectId={project.id}
			/>
		);
	return (
		<View style={styles.screen}>
			<Bar />
			{error ? (
				<Empty
					action={{ title: "Try again", onPress: () => void refresh() }}
					detail={error}
					title="Could not load"
				/>
			) : loaded ? (
				<Empty
					action={{
						title: "New project",
						onPress: () => router.push("/add-project"),
					}}
					detail="Start a new one, or open a repository."
					title="No projects yet"
				/>
			) : (
				<Loading />
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	sides: { backgroundColor: color.background, flex: 1, flexDirection: "row" },
	side: {
		borderRightColor: color.line,
		borderRightWidth: 1,
		width: SIDE_WIDTH,
	},
});
