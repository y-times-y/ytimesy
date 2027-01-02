import { type ErrorBoundaryProps, Stack } from "expo-router";
import { DarkTheme, ThemeProvider } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useUpdates } from "expo-updates";
import { useEffect } from "react";
import { AppState, Platform, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { MenuHost } from "@/components/menu";
import { Empty } from "@/components/ui";
import { reportError, watchCrashes } from "@/lib/crash-reports";
import { holdSplash, showApp } from "@/lib/splash";
import { color } from "@/lib/theme";
import { startRefreshing, stopRefreshing, useApp } from "@/stores/app";
import { useThreadNotifications } from "@/stores/notifications";
import { updateDownloaded, watchForUpdate } from "@/stores/update";

watchCrashes();
holdSplash();
void SystemUI.setBackgroundColorAsync(color.background);

const theme = {
	...DarkTheme,
	colors: {
		...DarkTheme.colors,
		primary: color.text,
		background: color.background,
		card: color.background,
		text: color.strong,
		border: color.line,
	},
};

const sheet = {
	presentation: "formSheet",
	headerShown: false,
	sheetGrabberVisible: true,
	sheetCornerRadius: 24,
	contentStyle: { backgroundColor: color.surface },
} as const;

/** The updater downloads on its own; say so once it has. */
function useDownloadedUpdate() {
	const { isUpdatePending, downloadedUpdate } = useUpdates();
	const id = downloadedUpdate?.updateId ?? "back";
	useEffect(() => {
		if (isUpdatePending) updateDownloaded(id);
	}, [isUpdatePending, id]);
}

/** The list stays current while the app is in front and rests behind. */
function useRefreshInFront(signedIn: boolean) {
	useEffect(() => {
		if (!signedIn) return;
		startRefreshing();
		const change = AppState.addEventListener("change", (state) => {
			if (state === "active") startRefreshing();
			else if (state === "background") stopRefreshing();
		});
		return () => {
			change.remove();
			stopRefreshing();
		};
	}, [signedIn]);
}

/** A screen that could not be drawn: said, reported, and a way back in. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
	useEffect(() => {
		showApp();
		reportError(error, "phone-screen");
	}, [error]);
	return (
		<View style={{ backgroundColor: color.background, flex: 1 }}>
			<Empty
				action={{ title: "Try again", onPress: () => void retry() }}
				detail="Your threads are safe and agents keep working."
				title="Something went wrong"
			/>
		</View>
	);
}

export default function RootLayout() {
	const signedIn = useApp((state) => state.signedIn);
	useRefreshInFront(signedIn);
	useThreadNotifications(signedIn);
	useDownloadedUpdate();
	useEffect(() => {
		const watching = watchForUpdate();
		return () => watching.remove();
	}, []);
	return (
		<GestureHandlerRootView>
			<KeyboardProvider>
				<ThemeProvider value={theme}>
					<StatusBar style="light" />
					<Stack
						screenOptions={{
							headerBackButtonDisplayMode: "minimal",
							headerShadowVisible: false,
							headerStyle: { backgroundColor: color.background },
							headerTintColor: color.text,
							headerTitleAlign: "center",
							contentStyle: { backgroundColor: color.background },
						}}
					>
						<Stack.Protected guard={signedIn}>
							<Stack.Screen name="index" options={{ headerShown: false }} />
							{/* Here, not in the screen: its own options arrive a frame late. */}
							<Stack.Screen name="pulls" options={{ title: "Pull requests" }} />
							<Stack.Screen name="pull/[number]" options={{ title: "" }} />
							<Stack.Screen name="issues" options={{ title: "Issues" }} />
							<Stack.Screen name="issue/[number]" options={{ title: "" }} />
							<Stack.Screen name="memory" options={{ title: "Memory" }} />
							<Stack.Screen
								name="project"
								options={{ title: "Project settings" }}
							/>
							<Stack.Screen name="secrets" options={{ title: "Secrets" }} />
							<Stack.Screen
								name="network"
								options={{ title: "Internet access" }}
							/>
							<Stack.Screen
								name="secret"
								options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }}
							/>
							<Stack.Screen
								name="project-machine"
								options={{ ...sheet, sheetAllowedDetents: [0.55, 1] }}
							/>
							<Stack.Screen
								name="machine-setup"
								options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
							/>
							<Stack.Screen
								name="write-issue"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="write-pull"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="memory-line"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="machine"
								options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
							/>
							<Stack.Screen
								name="new"
								options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
							/>
							<Stack.Screen
								name="add-project"
								options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }}
							/>
							<Stack.Screen
								name="preview"
								options={{ ...sheet, sheetAllowedDetents: [0.5, 1] }}
							/>
							<Stack.Screen
								name="plans"
								options={{ ...sheet, sheetAllowedDetents: [0.75, 1] }}
							/>
							<Stack.Screen name="archived" options={{ title: "Archived" }} />
							<Stack.Screen
								name="settings"
								// Tall enough that nothing, deleting the account least of all, is below its end.
								options={{ ...sheet, sheetAllowedDetents: [0.92] }}
							/>
							<Stack.Screen
								name="delete-account"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="models"
								options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
							/>
							<Stack.Screen
								name="ask"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="ai-permission"
								options={{ ...sheet, sheetAllowedDetents: [0.65, 1] }}
							/>
							<Stack.Screen
								name="step"
								options={{ ...sheet, sheetAllowedDetents: [0.6, 1] }}
							/>
							<Stack.Screen name="files" options={{ title: "Files" }} />
							<Stack.Screen name="file" options={{ title: "" }} />
							<Stack.Screen
								name="terminal"
								options={{
									// A swipe down scrolls the terminal; it does not close it.
									gestureEnabled: false,
									presentation:
										Platform.OS === "ios" ? "fullScreenModal" : "card",
									title: "Terminal",
								}}
							/>
							<Stack.Screen
								name="changes"
								options={{
									presentation: Platform.OS === "ios" ? "modal" : "card",
									title: "Changes",
								}}
							/>
						</Stack.Protected>
						<Stack.Protected guard={!signedIn}>
							<Stack.Screen
								name="sign-in"
								options={{ headerShown: false, animation: "fade" }}
							/>
						</Stack.Protected>
					</Stack>
					<MenuHost />
				</ThemeProvider>
			</KeyboardProvider>
		</GestureHandlerRootView>
	);
}
