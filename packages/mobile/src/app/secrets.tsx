import { router, Stack, useLocalSearchParams } from "expo-router";
import { Ellipsis, Plus, RefreshCw, Trash2 } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { RefreshControl, ScrollView, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	type PublicProjectSecret,
	SECRET_KIND_LABELS,
} from "#/domain/project-secret";
import { confirm, showMenu } from "@/components/menu";
import {
	Empty,
	ErrorNote,
	Icon,
	IconButton,
	Loading,
	Press,
	Txt,
} from "@/components/ui";
import { errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import {
	readSecrets,
	removeSecret,
	removeSharedSecret,
	useProjectSettings,
	useSharedSecrets,
} from "@/stores/project-settings";

/** The project's secrets by name. Their values are never shown again. */
export default function SecretsScreen() {
	const { projectId } = useLocalSearchParams<{ projectId: string }>();
	const insets = useSafeAreaInsets();
	const { secrets } = useProjectSettings(projectId);
	const shared = useSharedSecrets();
	const [error, setError] = useState<string | null>(null);
	const [pulling, setPulling] = useState(false);
	const load = useCallback(async () => {
		setError(null);
		await readSecrets(projectId).catch((cause) =>
			setError(errorMessage(cause)),
		);
	}, [projectId]);
	useEffect(() => void load(), [load]);

	const add = (secret?: PublicProjectSecret) =>
		router.push({
			pathname: "/secret",
			params: {
				projectId,
				...(secret ? { name: secret.name, kind: secret.kind } : {}),
			},
		});
	const remove = (
		secret: PublicProjectSecret,
		detail: string,
		act: () => Promise<void>,
	) =>
		confirm({
			title: `Remove ${secret.name}?`,
			detail,
			action: "Remove",
			danger: true,
			onConfirm: () => {
				setError(null);
				act().then(
					() => haptic("success"),
					(cause) => {
						setError(errorMessage(cause));
						haptic("failure");
					},
				);
			},
		});
	const removal = (secret: PublicProjectSecret, everywhere: boolean) => ({
		title: "Remove",
		icon: Trash2,
		danger: true,
		onPress: () =>
			everywhere
				? remove(secret, "No project will have it any more.", () =>
						removeSharedSecret(secret.id),
					)
				: remove(secret, "Agents in this project lose it.", () =>
						removeSecret(projectId, secret.id),
					),
	});

	const header = (
		<Stack.Screen
			options={{
				headerRight: () => (
					<IconButton
						icon={Plus}
						label="Add secret"
						onPress={() => add()}
						testID="add-secret"
					/>
				),
			}}
		/>
	);
	if (!secrets)
		return (
			<>
				{header}
				{error ? (
					<Empty
						action={{ title: "Try again", onPress: () => void load() }}
						detail={error}
						title="Could not load"
					/>
				) : (
					<Loading />
				)}
			</>
		);
	return (
		<ScrollView
			contentContainerStyle={[
				styles.content,
				column,
				{ paddingBottom: insets.bottom + space.xl },
			]}
			refreshControl={
				<RefreshControl
					onRefresh={() => {
						setPulling(true);
						void load().finally(() => setPulling(false));
					}}
					refreshing={pulling}
					tintColor={color.muted}
				/>
			}
			testID="secrets"
		>
			{header}
			{error ? <ErrorNote message={error} /> : null}
			{secrets.length ? (
				<View>
					<Txt size="small" tone="muted">
						Encrypted and never shown again.
					</Txt>
					{secrets.map((secret) => (
						<SecretRow
							key={secret.id}
							onPress={() =>
								showMenu({
									title: secret.name,
									items: [
										{
											title: "Replace value",
											icon: RefreshCw,
											onPress: () => add(secret),
										},
										removal(secret, false),
									],
								})
							}
							secret={secret}
						/>
					))}
				</View>
			) : (
				<View style={styles.fill}>
					<Empty
						action={{ title: "Add secret", onPress: () => add() }}
						detail="Encrypted and never shown again."
						title="No secrets yet"
					/>
				</View>
			)}
			{shared.length ? (
				<View>
					<Txt size="small" tone="secondary" weight="600">
						Shared with all projects
					</Txt>
					{shared.map((secret) => (
						<SecretRow
							key={secret.id}
							onPress={() =>
								showMenu({
									title: secret.name,
									items: [removal(secret, true)],
								})
							}
							secret={secret}
						/>
					))}
				</View>
			) : null}
		</ScrollView>
	);
}

function SecretRow({
	secret,
	onPress,
}: {
	secret: PublicProjectSecret;
	onPress: () => void;
}) {
	return (
		<Press
			accessibilityLabel={`${secret.name}, ${SECRET_KIND_LABELS[secret.kind]}`}
			onPress={onPress}
			sink={0.985}
			style={styles.row}
		>
			<View style={styles.grow}>
				<Txt numberOfLines={1} size="code" style={styles.name}>
					{secret.name}
				</Txt>
				<Txt numberOfLines={1} size="small" tone="muted">
					{SECRET_KIND_LABELS[secret.kind]} · {secret.hint}
					{secret.imported ? " · Imported" : ""}
				</Txt>
			</View>
			<Icon of={Ellipsis} size={18} tint={color.muted} />
		</Press>
	);
}

const styles = StyleSheet.create({
	content: { gap: space.xl, paddingHorizontal: space.lg, paddingTop: space.sm },
	fill: { minHeight: 360 },
	row: {
		alignItems: "center",
		borderBottomColor: color.line,
		borderBottomWidth: 1,
		flexDirection: "row",
		gap: space.md,
		minHeight: 66,
		paddingVertical: space.sm + 2,
	},
	grow: { flex: 1, gap: 2 },
	name: { fontSize: 14 },
});
