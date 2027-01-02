import { useState } from "react";
import { StyleSheet, View } from "react-native";
import { NOTICE_SWITCHES } from "#/domain/thread-notices";
import { Button, ErrorNote, Toggle, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { space } from "@/lib/theme";
import {
	allowNotifications,
	SHOWS_AGENTS,
	setNotifications,
	useNotifications,
} from "@/stores/notifications";

const SWITCHES = [
	...NOTICE_SWITCHES,
	...(SHOWS_AGENTS
		? [
				{
					setting: "working",
					title: "Agents at work",
					hint: "One silent list on your Lock Screen",
				} as const,
			]
		: []),
];

/** Which threads the phone tells about, or the way to let it. */
export function NotificationSettings() {
	const state = useNotifications();
	const [error, setError] = useState<string | null>(null);
	const attempt = (work: Promise<void>) => {
		setError(null);
		work.catch((cause) => setError(errorMessage(cause)));
	};
	return (
		<View style={styles.group}>
			<Txt size="small" tone="secondary" weight="600">
				Notifications
			</Txt>
			{state.allowed ? (
				SWITCHES.map(({ setting, title, hint }) => (
					<View key={setting} style={styles.row}>
						<View style={styles.grow}>
							<Txt size="row">{title}</Txt>
							<Txt size="small" tone="muted">
								{hint}
							</Txt>
						</View>
						<Toggle
							label={title}
							on={state[setting]}
							onChange={(on) => attempt(setNotifications({ [setting]: on }))}
							testID={`notify-${setting}`}
						/>
					</View>
				))
			) : (
				<Button
					kind="quiet"
					onPress={() => attempt(allowNotifications())}
					testID="allow-notifications"
					title="Turn on notifications"
				/>
			)}
			{error ? <ErrorNote message={error} /> : null}
		</View>
	);
}

const styles = StyleSheet.create({
	group: { gap: space.sm },
	row: { alignItems: "center", flexDirection: "row", minHeight: 48 },
	grow: { flex: 1 },
});
