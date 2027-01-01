import * as Clipboard from "expo-clipboard";
import {
	Copy,
	Ellipsis,
	Image as ImageIcon,
	Pencil,
	Trash2,
} from "lucide-react-native";
import { type ComponentRef, useRef } from "react";
import { ScrollView, StyleSheet, View } from "react-native";
import Animated, { FadeInDown } from "react-native-reanimated";
import type { UserMessageItem } from "#/domain/session-item";
import { waitingWords } from "#/domain/waiting-message";
import { color, space } from "@/lib/theme";
import type { ChatHandle } from "@/stores/chat";
import { showMenu } from "./menu";
import { Icon, IconButton, Press, Txt } from "./ui";

/** How far the tray reaches under the message box, so the two are one piece. */
const TUCKED = 16;
const ROW = 46;
/** Then the tray scrolls, and says how many wait. */
const MOST_ROWS = 3;

/** What can be done with a message the agent has not taken. */
export function waitingMenu(chat: ChatHandle, item: UserMessageItem) {
	showMenu({
		items: [
			// Its files would be lost on the way back to the composer.
			// Another's words are not the person's to change.
			...(item.attachments?.length || waitingWords(item).from
				? []
				: [
						{
							title: "Edit",
							icon: Pencil,
							onPress: () => void chat.editQueued(item.id, item.text),
						},
					]),
			{
				title: "Copy",
				icon: Copy,
				onPress: () => void Clipboard.setStringAsync(item.text),
			},
			{
				title: "Remove",
				icon: Trash2,
				danger: true,
				onPress: () => void chat.removeQueued(item.id),
			},
		],
	});
}

/** The messages behind the running turn, on top of the message box. */
export function WaitingTray({
	chat,
	items,
}: {
	chat: ChatHandle;
	items: readonly UserMessageItem[];
}) {
	const list = useRef<ComponentRef<typeof ScrollView>>(null);
	if (!items.length) return null;
	return (
		<Animated.View
			entering={FadeInDown.duration(180)}
			style={styles.tray}
			testID="waiting-tray"
		>
			{items.length > MOST_ROWS ? (
				<Txt size="tiny" style={styles.count} tone="muted" weight="600">
					{items.length} waiting
				</Txt>
			) : null}
			<ScrollView
				keyboardShouldPersistTaps="always"
				// The one just sent is the one to see.
				onContentSizeChange={() =>
					list.current?.scrollToEnd({ animated: false })
				}
				ref={list}
				scrollEnabled={items.length > MOST_ROWS}
				style={styles.rows}
			>
				{items.map((item) => (
					<Waiting chat={chat} item={item} key={item.id} />
				))}
			</ScrollView>
		</Animated.View>
	);
}

function Waiting({ chat, item }: { chat: ChatHandle; item: UserMessageItem }) {
	const leaving = item.released === true || item.sending === true;
	const menu = () => waitingMenu(chat, item);
	const words = waitingWords(item);
	const text = words.text || item.attachments?.[0]?.name || "";
	return (
		<View style={styles.row}>
			<Press
				accessibilityLabel={`Queued: ${words.from ? `${words.from}, ` : ""}${text}`}
				disabled={leaving}
				onPress={menu}
				quietlyDisabled
				style={styles.message}
				testID="waiting-message"
			>
				{words.from ? (
					<Txt numberOfLines={1} size="small" tone="muted" weight="600">
						{words.from}
					</Txt>
				) : null}
				{item.attachments?.length ? (
					<Icon of={ImageIcon} size={15} tint={color.muted} />
				) : null}
				<Txt
					numberOfLines={1}
					size="label"
					style={styles.text}
					tone="secondary"
				>
					{text}
				</Txt>
			</Press>
			{leaving ? (
				<View style={styles.leaving}>
					<Txt size="small" tone="muted">
						{item.released ? "Sending now" : "Queueing"}
					</Txt>
				</View>
			) : (
				<>
					<Press
						hitSlop={{ top: 8, bottom: 8, left: 6 }}
						onPress={() => void chat.sendQueuedNow(item.id)}
						sink={0.94}
						style={styles.send}
						testID="send-queued-now"
					>
						<Txt size="small" tone="strong" weight="600">
							Send now
						</Txt>
					</Press>
					<IconButton
						icon={Ellipsis}
						label="Queued message actions"
						onPress={menu}
						size={18}
						testID="waiting-actions"
						tint={color.muted}
					/>
				</>
			)}
		</View>
	);
}

const styles = StyleSheet.create({
	/** Tucked behind the message box. */
	tray: {
		backgroundColor: color.surface,
		borderColor: color.line,
		borderCurve: "continuous",
		borderTopLeftRadius: 20,
		borderTopRightRadius: 20,
		borderWidth: 1,
		marginBottom: -TUCKED,
		marginHorizontal: space.md,
		paddingBottom: TUCKED,
	},
	count: { paddingBottom: 2, paddingLeft: space.md + 2, paddingTop: 10 },
	rows: { flexGrow: 0, maxHeight: ROW * MOST_ROWS },
	row: {
		alignItems: "center",
		flexDirection: "row",
		height: ROW,
		paddingLeft: space.md + 2,
		paddingRight: space.xs,
	},
	message: {
		alignItems: "center",
		alignSelf: "stretch",
		flex: 1,
		flexDirection: "row",
		gap: 6,
		marginRight: space.md,
	},
	text: { flexShrink: 1 },
	send: {
		backgroundColor: color.bubble,
		borderCurve: "continuous",
		borderRadius: 14,
		justifyContent: "center",
		minHeight: 28,
		paddingHorizontal: space.md,
	},
	leaving: {
		alignItems: "center",
		flexDirection: "row",
		gap: 6,
		paddingRight: space.md,
	},
});

export const { tray } = styles;
