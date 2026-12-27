import { useState } from "react";
import { StyleSheet, Switch, View } from "react-native";
import { Button, ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { color, space } from "@/lib/theme";
import {
	allowNotifications,
	setNotifications,
	useNotifications,
} from "@/stores/notifications";

const KINDS = [
	{ setting: "needsYou", title: "A thread needs you" },
	{ setting: "finished", title: "A thread finishes" },
] as const;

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
				KINDS.map(({ setting, title }) => (
					<View key={setting} style={styles.row}>
						<Txt size="row" style={styles.grow}>
							{title}
						</Txt>
						<Switch
							accessibilityLabel={title}
							onValueChange={(on) =>
								attempt(setNotifications({ [setting]: on }))
							}
							testID={`notify-${setting}`}
							thumbColor={color.strong}
							trackColor={{ false: color.bubble, true: color.attention }}
							value={state[setting]}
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
