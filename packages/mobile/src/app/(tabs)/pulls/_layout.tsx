import { Stack } from "expo-router";
import { color } from "@/lib/theme";

export default function TabStack() {
	return (
		<Stack
			screenOptions={{
				contentStyle: { backgroundColor: color.background },
				headerShadowVisible: false,
				headerStyle: { backgroundColor: color.background },
				headerTintColor: color.text,
				headerLargeTitle: true,
				headerLargeStyle: { backgroundColor: color.background },
				headerLargeTitleShadowVisible: false,
			}}
		>
			{/* Here, not in the screen: a screen's own options arrive a frame late. */}
			<Stack.Screen name="index" options={{ title: "Pull requests" }} />
		</Stack>
	);
}
