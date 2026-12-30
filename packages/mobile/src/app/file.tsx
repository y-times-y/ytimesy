import { FlashList } from "@shopify/flash-list";
import * as Clipboard from "expo-clipboard";
import { Image } from "expo-image";
import { router, Stack, useLocalSearchParams } from "expo-router";
import {
	Copy,
	Ellipsis,
	MessageSquare,
	Share as ShareIcon,
} from "lucide-react-native";
import { useCallback, useEffect, useMemo, useState } from "react";
import { ScrollView, Share, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import {
	filePreviewKind,
	type WorkspaceFilePreview,
} from "#/domain/file-preview";
import { Code } from "@/components/code";
import { Markdown } from "@/components/markdown";
import { showMenu } from "@/components/menu";
import { Empty, IconButton, Loading, Txt } from "@/components/ui";
import { call, errorMessage } from "@/lib/api";
import { haptic } from "@/lib/haptics";
import { fromMachine } from "@/lib/machine";
import { color, space } from "@/lib/theme";
import { chatFor } from "@/stores/chat";

/** What the server says of a machine that is asleep. */
const ASLEEP = "Workspace is unavailable.";

/** One of a thread's files, as it is on its machine now. */
export default function FileScreen() {
	const { projectId, chatId, path } = useLocalSearchParams<{
		projectId: string;
		chatId: string;
		path: string;
	}>();
	const insets = useSafeAreaInsets();
	const [file, setFile] = useState<WorkspaceFilePreview | null>(null);
	const [waking, setWaking] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const read = useCallback(async () => {
		setError(null);
		const scope = { projectId, sessionId: chatId };
		try {
			const found = await fromMachine(
				scope,
				async () => {
					const answer = await call<WorkspaceFilePreview>("file", {
						...scope,
						path,
					});
					return answer.kind === "unavailable" && answer.reason === ASLEEP
						? null
						: answer;
				},
				() => setWaking(true),
			);
			if (!found) setError("The thread's machine did not start.");
			else if (found.kind === "unavailable") setError(found.reason);
			else setFile(found);
		} catch (cause) {
			setError(errorMessage(cause));
		}
	}, [projectId, chatId, path]);
	useEffect(() => void read(), [read]);

	const name = path.slice(path.lastIndexOf("/") + 1);
	const text = file?.kind === "text" ? file.text : null;
	const lines = useMemo(
		() => (text ?? "").replace(/\n$/, "").split("\n"),
		[text],
	);
	const ask = () => {
		const chat = chatFor(projectId, chatId);
		const { draft } = chat.store.getState();
		chat.setDraft(`${draft ? `${draft.trimEnd()} ` : ""}\`${path}\` `);
		router.dismissTo("/");
	};
	const more = () =>
		showMenu({
			title: path,
			items: [
				{ title: "Mention in the thread", icon: MessageSquare, onPress: ask },
				{
					title: "Copy path",
					icon: Copy,
					onPress: () => {
						haptic("success");
						void Clipboard.setStringAsync(path);
					},
				},
				...(text === null
					? []
					: [
							{
								title: "Copy contents",
								icon: Copy,
								onPress: () => {
									haptic("success");
									void Clipboard.setStringAsync(text);
								},
							},
							{
								title: "Share",
								icon: ShareIcon,
								onPress: () => void Share.share({ message: text }),
							},
						]),
			],
		});
	const foot = { paddingBottom: insets.bottom + space.xl };
	return (
		<View style={styles.screen} testID="file-screen">
			<Stack.Screen
				options={{
					title: name,
					headerRight: () => (
						<IconButton icon={Ellipsis} label="File actions" onPress={more} />
					),
				}}
			/>
			{error ? (
				<Empty
					action={{ title: "Try again", onPress: () => void read() }}
					detail={error}
					title="Could not open the file"
				/>
			) : !file ? (
				<Loading note={waking ? "Starting the machine" : undefined} />
			) : file.kind === "image" ? (
				<Image
					accessibilityLabel={name}
					contentFit="contain"
					source={{ uri: file.dataUrl }}
					style={styles.image}
				/>
			) : filePreviewKind(path) === "markdown" ? (
				<ScrollView contentContainerStyle={[styles.markdown, foot]}>
					<Markdown text={text ?? ""} />
				</ScrollView>
			) : (
				<FlashList
					contentContainerStyle={{ ...foot, paddingTop: space.sm }}
					data={lines}
					keyExtractor={(_, index) => String(index)}
					renderItem={({ item, index }) => (
						<View style={styles.line}>
							<Txt
								selectable={false}
								size="code"
								style={styles.number}
								tone="faint"
							>
								{index + 1}
							</Txt>
							<Txt selectable size="code" style={styles.code}>
								<Code
									language={name.split(".").pop()}
									text={item.replace(/\t/g, "  ") || " "}
								/>
							</Txt>
						</View>
					)}
				/>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	screen: { backgroundColor: color.background, flex: 1 },
	image: { flex: 1, margin: space.lg },
	markdown: { padding: space.lg },
	line: { flexDirection: "row", paddingRight: space.lg },
	number: { paddingRight: space.md, textAlign: "right", width: 52 },
	code: { flex: 1 },
});
