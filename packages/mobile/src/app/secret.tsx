import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import {
	type ProjectSecretKind,
	SECRET_KIND_HINTS,
	SECRET_KIND_LABELS,
} from "#/domain/project-secret";
import { Field } from "@/components/field";
import { SecretField } from "@/components/secret-field";
import { Choice } from "@/components/setting-row";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { secretNameTyped } from "@/lib/project-settings";
import { saveSecret, useProjectSettings } from "@/stores/project-settings";

const KINDS = Object.keys(SECRET_KIND_LABELS) as ProjectSecretKind[];

/** A new secret, or with a name a new value for that one. */
export default function SecretSheet() {
	const params = useLocalSearchParams<{
		projectId: string;
		name?: string;
		kind?: ProjectSecretKind;
	}>();
	const { secrets } = useProjectSettings(params.projectId);
	const [name, setName] = useState(params.name ?? "");
	const [value, setValue] = useState("");
	const [kind, setKind] = useState<ProjectSecretKind>(params.kind ?? "runtime");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const taken = secrets?.some((secret) => secret.name === name.trim());

	const save = async () => {
		setBusy(true);
		setError(null);
		try {
			await saveSecret(params.projectId, { name: name.trim(), value, kind });
			haptic("success");
			router.back();
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
			setBusy(false);
		}
	};
	return (
		<Sheet
			testID="secret"
			title={params.name ? `Replace ${params.name}` : "Add secret"}
			typing
		>
			{params.name ? null : (
				<Field
					accessibilityLabel="Name"
					autoCapitalize="characters"
					autoFocus
					editable={!busy}
					onChangeText={(text) => setName(secretNameTyped(text))}
					placeholder="DATABASE_URL"
					testID="secret-name"
					value={name}
				/>
			)}
			<SecretField
				disabled={busy}
				label="Value"
				onChange={setValue}
				placeholder={params.name ? "Paste the new value" : "Paste the value"}
				testID="secret-value"
				value={value}
			/>
			{taken ? (
				<Txt size="small" tone="secondary">
					Replaces the current value.
				</Txt>
			) : null}
			{params.name ? null : (
				<View>
					{KINDS.map((id) => (
						<Choice
							detail={SECRET_KIND_HINTS[id]}
							disabled={busy}
							key={id}
							onPress={() => setKind(id)}
							selected={id === kind}
							title={SECRET_KIND_LABELS[id]}
						/>
					))}
				</View>
			)}
			{error ? <ErrorNote message={error} /> : null}
			<Button
				busy={busy}
				disabled={!name.trim() || !value.trim()}
				onPress={() => void save()}
				testID="save-secret"
				title={taken ? "Replace" : "Save secret"}
			/>
		</Sheet>
	);
}
