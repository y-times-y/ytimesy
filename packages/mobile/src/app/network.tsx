import { useLocalSearchParams } from "expo-router";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { KeyboardAwareScrollView } from "react-native-keyboard-controller";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	parseDomainList,
	VM_NETWORK_CHOICES,
	type VmNetworkMode,
	type VmNetworkPolicy,
	vmNetworkPolicy,
} from "#/domain/vm-network-policy";
import { Field } from "@/components/field";
import { Choice } from "@/components/setting-row";
import { Button, Empty, ErrorNote, Loading, Txt } from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { space, type } from "@/lib/theme";
import { column } from "@/lib/wide";
import {
	readNetwork,
	saveNetwork,
	useProjectSettings,
} from "@/stores/project-settings";

/** What the machines of a project's threads can reach. */
export default function NetworkScreen() {
	const { projectId } = useLocalSearchParams<{ projectId: string }>();
	const { network } = useProjectSettings(projectId);
	const [error, setError] = useState<string | null>(null);
	const load = useCallback(async () => {
		setError(null);
		await readNetwork(projectId).catch((cause) =>
			setError(errorMessage(cause)),
		);
	}, [projectId]);
	useEffect(() => void load(), [load]);
	if (network)
		return (
			<NetworkForm
				// A newer answer starts the form again; the same one keeps what was typed.
				key={JSON.stringify(network)}
				projectId={projectId}
				saved={network}
			/>
		);
	return error ? (
		<Empty
			action={{ title: "Try again", onPress: () => void load() }}
			detail={error}
			title="Could not load"
		/>
	) : (
		<Loading />
	);
}

function NetworkForm({
	projectId,
	saved,
}: {
	projectId: string;
	saved: VmNetworkPolicy;
}) {
	const insets = useSafeAreaInsets();
	const [mode, setMode] = useState<VmNetworkMode>(saved.mode);
	const [text, setText] = useState(saved.domains.join("\n"));
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const changed =
		mode !== saved.mode ||
		parseDomainList(text).join() !== saved.domains.join();

	const save = async () => {
		setError(null);
		const policy = vmNetworkPolicy.safeParse({
			mode,
			domains: parseDomainList(text),
		});
		if (!policy.success)
			return setError(policy.error.issues[0]?.message ?? "Check the domains.");
		setBusy(true);
		try {
			await saveNetwork(projectId, policy.data);
			haptic("success");
		} catch (cause) {
			setError(errorMessage(cause));
			haptic("failure");
		} finally {
			setBusy(false);
		}
	};
	return (
		<KeyboardAwareScrollView
			contentContainerStyle={[
				styles.content,
				column,
				{ paddingBottom: insets.bottom + space.xl },
			]}
			keyboardShouldPersistTaps="handled"
			testID="network"
		>
			<View>
				{VM_NETWORK_CHOICES.map(({ id, name, description }) => (
					<Choice
						detail={description}
						disabled={busy}
						key={id}
						onPress={() => setMode(id)}
						selected={id === mode}
						title={name}
					/>
				))}
			</View>
			{mode === "full" ? null : (
				<View style={styles.domains}>
					<Txt size="small" tone="secondary">
						Allowed domains, one per line
					</Txt>
					<Field
						accessibilityLabel="Allowed domains"
						editable={!busy}
						keyboardType="url"
						multiline
						onChangeText={setText}
						placeholder={"api.example.com\n*.example.com"}
						style={styles.long}
						value={text}
					/>
				</View>
			)}
			{error ? <ErrorNote message={error} /> : null}
			{changed || busy ? (
				<Button
					busy={busy}
					onPress={() => void save()}
					testID="save-network"
					title="Save"
				/>
			) : (
				<Txt size="small" tone="muted">
					A change applies from each thread's next turn.
				</Txt>
			)}
		</KeyboardAwareScrollView>
	);
}

const styles = StyleSheet.create({
	content: { gap: space.lg, paddingHorizontal: space.lg, paddingTop: space.sm },
	domains: { gap: space.sm },
	long: {
		fontFamily: type.code.fontFamily,
		fontSize: 14,
		maxHeight: 260,
		minHeight: 110,
		paddingVertical: space.md,
		textAlignVertical: "top",
	},
});
