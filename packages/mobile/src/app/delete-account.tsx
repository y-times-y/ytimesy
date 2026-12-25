import { useState } from "react";
import { StyleSheet, TextInput } from "react-native";
import {
	accountDeletionConfirmed,
	accountDeletionPhrase,
} from "#/domain/account-deletion";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, radius, space, type } from "@/lib/theme";
import { deleteAccount, useApp } from "@/stores/app";

/** Deletes the account once its email is typed; the sign-in screen follows. */
export default function DeleteAccountSheet() {
	const account = useApp((state) => state.account);
	const [typed, setTyped] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	if (!account) return null;
	const remove = async () => {
		setBusy(true);
		setError(null);
		try {
			await deleteAccount(typed);
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
			setBusy(false);
		}
	};
	return (
		<Sheet title="Delete account" typing>
			<Txt size="label" tone="secondary">
				Deletes your projects, threads, cloud machines, saved files and
				connections for good. Your GitHub repositories stay.
			</Txt>
			<Txt size="label" tone="secondary">
				Type{" "}
				<Txt size="label" tone="strong" weight="600">
					{accountDeletionPhrase(account)}
				</Txt>{" "}
				to confirm.
			</Txt>
			<TextInput
				accessibilityLabel="Confirmation"
				autoCapitalize="none"
				autoComplete="off"
				autoCorrect={false}
				editable={!busy}
				keyboardAppearance="dark"
				keyboardType="email-address"
				maxFontSizeMultiplier={1.6}
				onChangeText={setTyped}
				selectionColor={color.link}
				style={styles.input}
				testID="delete-confirmation"
				value={typed}
			/>
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy}
				disabled={!accountDeletionConfirmed(account, typed)}
				kind="danger"
				onPress={remove}
				testID="delete-account-confirm"
				title="Delete my account"
			/>
		</Sheet>
	);
}

const styles = StyleSheet.create({
	input: {
		backgroundColor: color.raised,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		color: color.text,
		fontSize: type.body.fontSize,
		minHeight: 48,
		paddingHorizontal: space.md,
	},
});
