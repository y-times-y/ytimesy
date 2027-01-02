import { router } from "expo-router";
import { ArrowUpRight, ChevronRight } from "lucide-react-native";
import { StyleSheet, View } from "react-native";
import { phoneAppPage } from "#/domain/phone-app-page";
import { openLink } from "@/components/markdown";
import { confirm } from "@/components/menu";
import { NotificationSettings } from "@/components/notification-settings";
import { Sheet } from "@/components/sheet";
import { TrainingSetting } from "@/components/training-setting";
import { Button, Icon, Press, Txt } from "@/components/ui";
import { APP_VERSION, BASE_URL } from "@/lib/config";
import { APP_RUNS } from "@/lib/installed";
import { color, space } from "@/lib/theme";
import { signOut, useApp } from "@/stores/app";
import { NOTIFICATIONS_OFFERED } from "@/stores/notifications";

const LINKS = [
	{ title: "Open on the web", path: "/" },
	{ title: "Support", path: "/support" },
] as const;

const PAGES = [
	{ title: "Privacy policy", path: "/privacy" },
	{ title: "Terms", path: "/terms" },
] as const;

const SCREENS = [
	{ title: "Project settings", path: "/project" },
	{ title: "AI plans", path: "/plans" },
	{ title: "Archived", path: "/archived" },
] as const;

export default function SettingsSheet() {
	const account = useApp((state) => state.account);
	return (
		<Sheet title={account?.name || "Account"}>
			{account ? (
				<Txt selectable size="label" tone="muted">
					{account.email}
				</Txt>
			) : null}
			{NOTIFICATIONS_OFFERED ? <NotificationSettings /> : null}
			<TrainingSetting />
			<View>
				{SCREENS.map(({ title, path }) => (
					<Press
						key={path}
						onPress={() => router.replace(path)}
						style={styles.row}
					>
						<Txt size="row" style={styles.grow}>
							{title}
						</Txt>
						<Icon of={ChevronRight} size={16} tint={color.muted} />
					</Press>
				))}
				{LINKS.map(({ title, path }) => (
					<Press
						accessibilityRole="link"
						key={title}
						onPress={() => openLink(phoneAppPage(BASE_URL, path))}
						style={styles.row}
					>
						<Txt size="row" style={styles.grow}>
							{title}
						</Txt>
						<Icon of={ArrowUpRight} size={16} tint={color.muted} />
					</Press>
				))}
			</View>
			<Button
				kind="danger"
				onPress={() =>
					confirm({
						title: "Sign out of ytimesy?",
						action: "Sign out",
						danger: true,
						onConfirm: () => {
							router.back();
							void signOut();
						},
					})
				}
				style={styles.signOut}
				testID="sign-out"
				title="Sign out"
			/>
			{account ? (
				<Press
					onPress={() => router.replace("/delete-account")}
					style={styles.remove}
					testID="delete-account"
				>
					<Txt size="label" tone="muted">
						Delete account
					</Txt>
				</Press>
			) : null}
			<View style={styles.foot}>
				{PAGES.map(({ title, path }) => (
					<Press
						accessibilityRole="link"
						hitSlop={12}
						key={title}
						onPress={() => openLink(phoneAppPage(BASE_URL, path))}
					>
						<Txt size="tiny" tone="muted">
							{title}
						</Txt>
					</Press>
				))}
				<Txt size="tiny" tone="faint">
					Version {APP_VERSION}
					{APP_RUNS ? ` (${APP_RUNS})` : ""}
				</Txt>
			</View>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		borderBottomColor: color.line,
		borderBottomWidth: 1,
		flexDirection: "row",
		minHeight: 54,
	},
	grow: { flex: 1 },
	signOut: { backgroundColor: color.press, marginTop: space.sm },
	remove: { alignItems: "center", justifyContent: "center", minHeight: 44 },
	foot: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.lg,
		justifyContent: "center",
	},
});
