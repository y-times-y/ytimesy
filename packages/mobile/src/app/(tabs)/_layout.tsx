import { NativeTabs } from "expo-router/native-tabs";
import { sectionOf } from "@/lib/chats";
import { color } from "@/lib/theme";
import { useApp } from "@/stores/app";

export default function TabsLayout() {
	const waiting = useApp(
		({ chats }) =>
			chats.filter((chat) => !chat.role && sectionOf(chat) === "needs-you")
				.length,
	);
	return (
		<NativeTabs
			backgroundColor={color.background}
			indicatorColor={color.selected}
			tintColor={color.strong}
		>
			<NativeTabs.Trigger name="(threads)">
				<NativeTabs.Trigger.Icon
					src={require("../../../assets/tab-threads.png")}
				/>
				<NativeTabs.Trigger.Label>Threads</NativeTabs.Trigger.Label>
				{waiting ? (
					<NativeTabs.Trigger.Badge>{String(waiting)}</NativeTabs.Trigger.Badge>
				) : null}
			</NativeTabs.Trigger>
			<NativeTabs.Trigger name="pulls">
				<NativeTabs.Trigger.Icon
					src={require("../../../assets/tab-pulls.png")}
				/>
				<NativeTabs.Trigger.Label>Pull requests</NativeTabs.Trigger.Label>
			</NativeTabs.Trigger>
		</NativeTabs>
	);
}
