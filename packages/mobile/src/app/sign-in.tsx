import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Wordmark } from "@/components/brand";
import { openLink } from "@/components/markdown";
import { Button, ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { BASE_URL } from "@/lib/config";
import { signIn } from "@/lib/sign-in";
import { showApp } from "@/lib/splash";
import { space } from "@/lib/theme";
import { adoptSession } from "@/stores/app";

const WAYS = [
	{ provider: "github", title: "Continue with GitHub", kind: "primary" },
	{ provider: "google", title: "Continue with Google", kind: "quiet" },
	{ provider: "email", title: "Continue with email", kind: "quiet" },
] as const;

export default function SignInScreen() {
	useEffect(showApp, []);
	const insets = useSafeAreaInsets();
	const [busy, setBusy] = useState<string | null>(null);
	const [error, setError] = useState<string | null>(null);

	const start = async (provider: (typeof WAYS)[number]["provider"]) => {
		setBusy(provider);
		setError(null);
		try {
			const session = await signIn(provider);
			if (session) await adoptSession(session);
		} catch (cause) {
			setError(errorMessage(cause));
		} finally {
			setBusy(null);
		}
	};

	return (
		<View
			style={[
				styles.screen,
				{ paddingBottom: insets.bottom + space.xl, paddingTop: insets.top },
			]}
		>
			<View style={styles.brand}>
				<Wordmark size={44} />
				<Txt size="body" style={styles.center} tone="secondary">
					Your coding agents, wherever you are.
				</Txt>
			</View>
			{error ? <ErrorNote message={error} /> : null}
			<View style={styles.ways}>
				{WAYS.map(({ provider, title, kind }) => (
					<Button
						busy={busy === provider}
						disabled={busy !== null}
						key={provider}
						kind={kind}
						onPress={() => start(provider)}
						testID={`sign-in-${provider}`}
						title={title}
					/>
				))}
			</View>
			<Txt size="tiny" style={styles.center} tone="muted">
				By continuing you agree to the{" "}
				<Txt
					onPress={() => openLink(`${BASE_URL}/terms`)}
					size="tiny"
					tone="secondary"
				>
					Terms
				</Txt>{" "}
				and{" "}
				<Txt
					onPress={() => openLink(`${BASE_URL}/privacy`)}
					size="tiny"
					tone="secondary"
				>
					Privacy Policy
				</Txt>
				.
			</Txt>
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { flex: 1, gap: space.lg, paddingHorizontal: space.xl },
	brand: {
		alignItems: "center",
		flex: 1,
		gap: space.lg,
		justifyContent: "center",
	},
	ways: { gap: space.md },
	center: { textAlign: "center" },
});
