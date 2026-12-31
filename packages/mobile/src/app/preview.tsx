import { router, useLocalSearchParams } from "expo-router";
import * as WebBrowser from "expo-web-browser";
import { Ellipsis } from "lucide-react-native";
import { useCallback, useEffect, useState } from "react";
import { Share, StyleSheet, View } from "react-native";
import type {
	PreviewPortView,
	WorkspacePreviews,
} from "#/domain/workspace-preview";
import { confirm, showMenu } from "@/components/menu";
import { Sheet } from "@/components/sheet";
import { Button, ErrorNote, IconButton, Loading, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { space } from "@/lib/theme";
import { chatFor } from "@/stores/chat";

/** 0.0.0.0, because the way in from outside reaches nothing bound to localhost. */
const START_APP =
	"Run this project's app in the background, listening on 0.0.0.0, and tell me its port when it answers.";

/** The apps running on a thread's machine, opened in the system's browser sheet. */
export default function PreviewSheet() {
	const { projectId, chatId } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
	}>();
	const [previews, setPreviews] = useState<WorkspacePreviews | null>(null);
	/** The port being opened or shared, or "start". */
	const [busy, setBusy] = useState<number | "start" | null>(null);
	const [error, setError] = useState<string | null>(null);
	const scope = { projectId, sessionId: chatId };
	// Read once and by hand: each look keeps the machine awake.
	const read = useCallback(async () => {
		setPreviews(null);
		setError(null);
		try {
			setPreviews(
				await call<WorkspacePreviews>("previews", {
					projectId,
					sessionId: chatId,
				}),
			);
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, [projectId, chatId]);
	useEffect(() => void read(), [read]);

	const run = async (what: number | "start", work: () => Promise<unknown>) => {
		if (busy !== null) return;
		setBusy(what);
		setError(null);
		try {
			await work();
		} catch (cause) {
			haptic("failure");
			setError(errorMessage(cause));
		} finally {
			setBusy(null);
		}
	};
	const open = (port: number) =>
		run(port, async () => {
			// The link signs that browser in to this one app, for a while.
			const { url } = await call<{ url: string }>("openPreview", {
				...scope,
				port,
			});
			void WebBrowser.openBrowserAsync(url);
		});
	const setShared = (port: number, shared: boolean) =>
		run(port, async () => {
			const { shareUrl } = await call<{ shareUrl: string | null }>(
				"sharePreview",
				{ ...scope, port, shared },
			);
			setPreviews((now) =>
				now?.status === "ready"
					? {
							...now,
							ports: now.ports.map((one) =>
								one.port === port ? { ...one, shareUrl } : one,
							),
						}
					: now,
			);
			if (shareUrl) void Share.share({ message: shareUrl });
		});
	const more = ({ port, shareUrl }: PreviewPortView) =>
		showMenu({
			title: `Port ${port}`,
			items: shareUrl
				? [
						{
							title: "Share link",
							onPress: () => void Share.share({ message: shareUrl }),
						},
						{
							title: "Stop sharing",
							danger: true,
							onPress: () => void setShared(port, false),
						},
					]
				: [
						{
							title: "Share a public link",
							onPress: () =>
								confirm({
									title: `Share port ${port}?`,
									detail: "Anyone with the link can open the app.",
									action: "Share",
									onConfirm: () => void setShared(port, true),
								}),
						},
					],
		});
	const start = () =>
		run("start", async () => {
			const chat = chatFor(projectId, chatId);
			if (await chat.send(START_APP)) return router.back();
			throw new Error(chat.store.getState().error ?? "Could not send that.");
		});

	const ports = previews?.status === "ready" ? previews.ports : [];
	const reachable = ports.some(({ loopbackOnly }) => !loopbackOnly);
	return (
		<Sheet testID="preview" title="Preview">
			{error ? <ErrorNote message={error} /> : null}
			{ports.map((one) => (
				<View key={one.port} style={styles.row}>
					<View style={styles.grow}>
						<Txt size="row">Port {one.port}</Txt>
						<Txt size="small" tone="muted">
							{one.loopbackOnly
								? "Only reachable inside the machine"
								: one.shareUrl
									? "Anyone with the link"
									: "Only you"}
						</Txt>
					</View>
					{one.loopbackOnly ? null : (
						<>
							<Button
								busy={busy === one.port}
								disabled={busy !== null}
								onPress={() => open(one.port)}
								testID={`open-${one.port}`}
								title="Open"
							/>
							<IconButton
								icon={Ellipsis}
								label={`Share port ${one.port}`}
								onPress={() => more(one)}
							/>
						</>
					)}
				</View>
			))}
			{previews ? (
				<>
					{reachable ? null : (
						<>
							<Txt size="label" tone="secondary">
								{previews.status === "unavailable"
									? previews.reason
									: previews.status === "asleep"
										? "The machine is asleep, so no app is running."
										: ports.length
											? "The agent can restart the app so it opens here."
											: "No app is running."}
							</Txt>
							<Button
								busy={busy === "start"}
								onPress={start}
								testID="start-app"
								title="Ask the agent to run it"
							/>
						</>
					)}
					<Button kind="quiet" onPress={() => void read()} title="Look again" />
				</>
			) : error ? (
				<Button kind="quiet" onPress={() => void read()} title="Try again" />
			) : (
				<View style={styles.loading}>
					<Loading />
				</View>
			)}
		</Sheet>
	);
}

const styles = StyleSheet.create({
	row: {
		alignItems: "center",
		flexDirection: "row",
		gap: space.sm,
		minHeight: 56,
	},
	grow: { flex: 1, gap: 2 },
	loading: { height: 120 },
});
