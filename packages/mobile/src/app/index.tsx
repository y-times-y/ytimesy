import { useFocusEffect } from "expo-router";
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
	DrawerType,
} from "react-native-gesture-handler/ReanimatedDrawerLayout";
import { Bar, SidebarProgress } from "@/components/bar";
import { ChatView } from "@/components/chat-view";
import { openLink } from "@/components/markdown";
import { Sidebar } from "@/components/sidebar";
import { Empty, Loading } from "@/components/ui";
import { BASE_URL } from "@/lib/config";
import { showApp } from "@/lib/splash";
import { color } from "@/lib/theme";
import { refresh, useApp } from "@/stores/app";
import { sidebar, startingProject, useHere } from "@/stores/here";

/** Wide enough to start past the system's own back gesture on Android. */
const EDGE = 100;

/** Always in a thread: a new one at first. The others are in the sidebar. */
export default function HomeScreen() {
	const { width } = useWindowDimensions();
	const [open, setOpen] = useState(false);
	const search = useRef<ComponentRef<typeof TextInput>>(null);
	useEffect(showApp, []);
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
	return (
		<DrawerLayout
			drawerBackgroundColor={color.background}
			drawerType={DrawerType.SLIDE}
			drawerWidth={Math.min(width * 0.86, 360)}
			edgeWidth={EDGE}
			keyboardDismissMode={DrawerKeyboardDismissMode.ON_DRAG}
			minSwipeDistance={12}
			onDrawerClose={() => {
				setOpen(false);
				search.current?.blur();
			}}
			onDrawerOpen={() => setOpen(true)}
			// The page's own colour: the thread fades, and its strip has no edges.
			overlayColor="rgba(10,10,10,0.6)"
			ref={sidebar}
			renderNavigationView={() => <Sidebar search={search} />}
		>
			{(progress) => (
				<SidebarProgress value={progress ?? null}>
					<Current />
				</SidebarProgress>
			)}
		</DrawerLayout>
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
						title: "Open ytimesy.com",
						onPress: () => openLink(BASE_URL),
					}}
					detail="Add a repository on the web, then start threads here."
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
});
