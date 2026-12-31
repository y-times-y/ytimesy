import { FlashList } from "@shopify/flash-list";
import { useCallback, useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { type ArchivedItem, archiveDaysLeft } from "#/domain/archive";
import { Button, Empty, ErrorNote, Loading, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { color, space } from "@/lib/theme";
import { column } from "@/lib/wide";
import { restore } from "@/stores/app";

const left = (item: ArchivedItem) => {
	const days = archiveDaysLeft(item.archivedAt, Date.now());
	return days ? `${days} ${days === 1 ? "day" : "days"} left` : "Last day";
};

/** Threads and projects put away: each can come back until it is deleted. */
export default function ArchivedScreen() {
	const [items, setItems] = useState<readonly ArchivedItem[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState<string | null>(null);
	const read = useCallback(async () => {
		setError(null);
		try {
			setItems(await call<ArchivedItem[]>("archived", {}));
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, []);
	useEffect(() => void read(), [read]);
	const bringBack = async (item: ArchivedItem) => {
		setBusy(item.id);
		setError(null);
		try {
			await restore(item);
			haptic("success");
			setItems((now) => now?.filter(({ id }) => id !== item.id) ?? null);
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
		} finally {
			setBusy(null);
		}
	};
	if (!items)
		return error ? (
			<Empty
				action={{ title: "Try again", onPress: () => void read() }}
				detail={error}
				title="Could not load"
			/>
		) : (
			<Loading />
		);
	return (
		<View style={styles.screen} testID="archived-screen">
			{error ? (
				<View style={styles.error}>
					<ErrorNote message={error} />
				</View>
			) : null}
			{items.length ? (
				<FlashList
					contentContainerStyle={styles.list}
					data={items}
					extraData={busy}
					keyExtractor={({ id }) => id}
					renderItem={({ item }) => (
						<View style={[styles.row, column]}>
							<View style={styles.names}>
								<Txt numberOfLines={1} size="row">
									{item.title}
								</Txt>
								<Txt numberOfLines={1} size="small" tone="muted">
									{[
										item.kind === "project" ? "Project" : item.projectName,
										left(item),
									]
										.filter(Boolean)
										.join(" · ")}
								</Txt>
							</View>
							<Button
								busy={busy === item.id}
								disabled={busy !== null}
								kind="quiet"
								onPress={() => void bringBack(item)}
								testID={`restore-${item.id}`}
								title="Restore"
							/>
						</View>
					)}
				/>
			) : (
				<Empty title="Nothing archived" />
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	error: { padding: space.lg },
	list: { paddingBottom: space.xl * 2, paddingHorizontal: space.lg },
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.md,
		minHeight: 64,
	},
	names: { flex: 1, gap: 2 },
});
