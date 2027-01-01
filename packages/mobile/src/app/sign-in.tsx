import * as Apple from "expo-apple-authentication";
import { Mail } from "lucide-react-native";
import { useEffect, useState } from "react";
import { Platform, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { phoneAppPage } from "#/domain/phone-app-page";
import { Wordmark } from "@/components/brand";
import { openLink } from "@/components/markdown";
import { Mark } from "@/components/marks";
import { Button, ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { BASE_URL } from "@/lib/config";
import { signIn, signInWithApple } from "@/lib/sign-in";
import { showApp } from "@/lib/splash";
import { color, radius, space } from "@/lib/theme";
import { column } from "@/lib/wide";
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

	const start = async (
		provider: (typeof WAYS)[number]["provider"] | "apple",
	) => {
		if (busy) return;
		setBusy(provider);
		setError(null);
		try {
			const session = await (provider === "apple"
				? signInWithApple()
				: signIn(provider));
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
			<View style={[column, styles.ways]}>
				{Platform.OS === "ios" ? (
					// Apple's own button: its look and words are Apple's rules.
					<Apple.AppleAuthenticationButton
						buttonStyle={Apple.AppleAuthenticationButtonStyle.WHITE}
						buttonType={Apple.AppleAuthenticationButtonType.CONTINUE}
						cornerRadius={radius.md}
						onPress={() => start("apple")}
						style={[styles.apple, busy ? styles.waiting : null]}
						testID="sign-in-apple"
					/>
				) : null}
				{WAYS.map(({ provider, title, kind }) => (
					<Button
						busy={busy === provider}
						disabled={busy !== null}
						icon={
							provider === "email" ? (
								<Mail color={color.text} size={19} strokeWidth={1.75} />
							) : (
								<Mark
									of={provider}
									size={19}
									tint={kind === "primary" ? color.onPrimary : color.text}
								/>
							)
						}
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
					onPress={() => openLink(phoneAppPage(BASE_URL, "/terms"))}
					size="tiny"
					tone="secondary"
				>
					Terms
				</Txt>{" "}
				and{" "}
				<Txt
					onPress={() => openLink(phoneAppPage(BASE_URL, "/privacy"))}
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
	ways: { gap: space.md, maxWidth: 420 },
	apple: { height: 46 },
	waiting: { opacity: 0.35 },
	center: { textAlign: "center" },
});
