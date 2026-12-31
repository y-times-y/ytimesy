import { Stack } from "expo-router";
import { DarkTheme, ThemeProvider } from "expo-router/react-navigation";
import { StatusBar } from "expo-status-bar";
import * as SystemUI from "expo-system-ui";
import { useEffect } from "react";
import { AppState, Platform } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { MenuHost } from "@/components/menu";
import { holdSplash } from "@/lib/splash";
import { color } from "@/lib/theme";
import { startRefreshing, stopRefreshing, useApp } from "@/stores/app";
import { useThreadNotifications } from "@/stores/notifications";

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

export default function RootLayout() {
	const signedIn = useApp((state) => state.signedIn);
	useRefreshInFront(signedIn);
	useThreadNotifications(signedIn);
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
