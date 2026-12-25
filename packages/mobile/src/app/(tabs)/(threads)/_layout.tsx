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
			}}
		/>
	);
}
