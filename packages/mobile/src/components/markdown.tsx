import * as Clipboard from "expo-clipboard";
import * as WebBrowser from "expo-web-browser";
import { Check, Copy } from "lucide-react-native";
import { marked, type Token, type Tokens } from "marked";
import { memo, type ReactNode, useMemo, useState } from "react";
import { Linking, ScrollView, StyleSheet, Text, View } from "react-native";
import { haptic } from "@/lib/haptics";
import { highlight } from "@/lib/highlight";
import { color, mono, radius, space, type } from "@/lib/theme";
import { Icon, Press, Txt } from "./ui";

/** Links in a reply open over the app; anything that is not a web page is the system's. */
export function openLink(url: string) {
	if (/^https?:\/\//i.test(url)) void WebBrowser.openBrowserAsync(url);
	else if (/^mailto:/i.test(url)) void Linking.openURL(url).catch(() => null);
}

const ENTITIES: Readonly<Record<string, string>> = {
	"&amp;": "&",
	"&lt;": "<",
	"&gt;": ">",
	"&quot;": '"',
	"&#39;": "'",
};
const plain = (text: string) =>
	text.replace(
		/&(?:amp|lt|gt|quot|#39);/g,
		(entity) => ENTITIES[entity] ?? entity,
	);

function inline(tokens: readonly Token[] | undefined, key = ""): ReactNode[] {
	return (tokens ?? []).map((token, index) => {
		const id = `${key}${index}`;
		switch (token.type) {
			case "strong":
				return (
					<Text key={id} style={styles.strong}>
						{inline(token.tokens, `${id}-`)}
					</Text>
				);
			case "em":
				return (
					<Text key={id} style={styles.em}>
						{inline(token.tokens, `${id}-`)}
					</Text>
				);
			case "del":
				return (
					<Text key={id} style={styles.del}>
						{inline(token.tokens, `${id}-`)}
					</Text>
				);
			case "codespan":
				return (
					<Text key={id} style={styles.codespan}>
						{plain(token.text)}
					</Text>
				);
			case "link":
				return (
					<Text
						accessibilityRole="link"
						key={id}
						onPress={() => openLink(token.href)}
						style={styles.link}
					>
						{inline(token.tokens, `${id}-`)}
					</Text>
				);
			case "image":
				return (
					<Text
						key={id}
						onPress={() => openLink(token.href)}
						style={styles.link}
					>
						{token.text || "Image"}
					</Text>
				);
			case "br":
				return "\n";
			case "html":
				return /^<br\s*\/?>/i.test(token.raw) ? "\n" : token.raw;
			case "text":
			case "escape":
				return "tokens" in token && token.tokens
					? inline(token.tokens, `${id}-`)
					: plain(token.text);
			default:
				return token.raw;
		}
	});
}

function Blocks({ tokens }: { tokens: readonly Token[] }) {
	return tokens
		.filter((token) => token.type !== "space" && token.type !== "def")
		.map((token, index) => (
			// A reply only grows at its end: a block's place is its identity.
			// biome-ignore lint/suspicious/noArrayIndexKey: see above
			<Block key={index} raw={token.raw} token={token} />
		));
}

/** Redrawn only when its own source changes, so streaming costs one block. */
const Block = memo(
	function Block({ token }: { token: Token; raw: string }) {
		switch (token.type) {
			case "heading":
				return (
					<Text
						accessibilityRole="header"
						selectable
						style={[
							styles.text,
							styles.strong,
							token.depth <= 2 ? styles.heading : styles.subheading,
						]}
					>
						{inline(token.tokens)}
					</Text>
				);
			case "code":
				return <CodeBlock language={token.lang} text={token.text} />;
			case "blockquote":
				return (
					<View style={styles.quote}>
						<Blocks tokens={token.tokens ?? []} />
					</View>
				);
			case "list":
				return <List list={token as Tokens.List} />;
			case "table":
				return <Table table={token as Tokens.Table} />;
			case "hr":
				return <View style={styles.rule} />;
			case "html":
				return (
					<Text selectable style={styles.text}>
						{token.raw.trim()}
					</Text>
				);
			default:
				return (
					<Text selectable style={styles.text}>
						{"tokens" in token && token.tokens
							? inline(token.tokens)
							: plain(("text" in token && token.text) || token.raw)}
					</Text>
				);
		}
	},
	(before, after) => before.raw === after.raw,
);

function List({ list }: { list: Tokens.List }) {
	const start = Number(list.start) || 1;
	return (
		<View style={styles.list}>
			{list.items.map((item, index) => (
				// biome-ignore lint/suspicious/noArrayIndexKey: an item's place is its identity
				<View key={index} style={styles.item}>
					<Text style={[styles.text, styles.bullet]}>
						{item.task
							? item.checked
								? "☑"
								: "☐"
							: list.ordered
								? `${start + index}.`
								: "•"}
					</Text>
					<View style={styles.itemBody}>
						<Blocks
							tokens={item.tokens.filter(({ type }) => type !== "checkbox")}
						/>
					</View>
				</View>
			))}
		</View>
	);
}

function Table({ table }: { table: Tokens.Table }) {
	const row = (cells: Tokens.TableCell[], key: string, header = false) => (
		<View key={key} style={[styles.tableRow, header ? styles.tableHead : null]}>
			{cells.map((cell, column) => (
				<View key={`${key}-${table.header[column]?.text}`} style={styles.cell}>
					<Text
						selectable
						style={[
							styles.text,
							styles.cellText,
							header ? styles.strong : null,
						]}
					>
						{inline(cell.tokens)}
					</Text>
				</View>
			))}
		</View>
	);
	return (
		<ScrollView
			contentContainerStyle={styles.table}
			horizontal
			showsHorizontalScrollIndicator={false}
		>
			<View>
				{row(table.header, "head", true)}
				{table.rows.map((cells, index) => row(cells, `row-${index}`))}
			</View>
		</ScrollView>
	);
}

/** Code or output: it scrolls sideways instead of wrapping, and copies in one tap. */
export function CodeBlock({
	text,
	language,
}: {
	text: string;
	language?: string;
}) {
	const [copied, setCopied] = useState(false);
	const parts = useMemo(
		() => highlight(text.replace(/\n$/, ""), language),
		[text, language],
	);
	const copy = async () => {
		await Clipboard.setStringAsync(text);
		haptic("select");
		setCopied(true);
		setTimeout(() => setCopied(false), 1_500);
	};
	return (
		<View style={styles.code}>
			<View style={styles.codeBar}>
				<Txt size="tiny" tone="muted">
					{language || "text"}
				</Txt>
				<Press accessibilityLabel="Copy code" hitSlop={12} onPress={copy}>
					<Icon
						of={copied ? Check : Copy}
						size={15}
						tint={copied ? color.success : color.muted}
					/>
				</Press>
			</View>
			<ScrollView horizontal showsHorizontalScrollIndicator={false}>
				<Text selectable style={styles.codeText}>
					{parts.map((part, index) => (
						// biome-ignore lint/suspicious/noArrayIndexKey: parts follow the text's order
						<Text key={index} style={toneStyle[part.tone]}>
							{part.text}
						</Text>
					))}
				</Text>
			</ScrollView>
		</View>
	);
}

/** A reply as the web draws it. Raw HTML stays text. */
export const Markdown = memo(function Markdown({ text }: { text: string }) {
	const tokens = useMemo(() => marked.lexer(text, { gfm: true }), [text]);
	return (
		<View style={styles.blocks}>
			<Blocks tokens={tokens} />
		</View>
	);
});

const styles = StyleSheet.create({
	blocks: { gap: space.md },
	text: { ...type.body, color: color.text },
	strong: { color: color.strong, fontWeight: "600" },
	em: { fontStyle: "italic" },
	del: { textDecorationLine: "line-through" },
	link: { color: color.link },
	codespan: {
		backgroundColor: color.raised,
		color: color.strong,
		fontFamily: mono,
		fontSize: 14,
	},
	heading: { fontSize: 19, lineHeight: 26, marginTop: space.xs },
	subheading: { fontSize: 16, lineHeight: 24, marginTop: space.xs },
	quote: {
		borderLeftColor: color.faint,
		borderLeftWidth: 2,
		gap: space.sm,
		paddingLeft: space.md,
	},
	list: { gap: 6 },
	item: { flexDirection: "row", gap: space.sm },
	itemBody: { flex: 1, gap: 6 },
	bullet: { color: color.muted, minWidth: 16 },
	rule: { backgroundColor: color.line, height: 1, marginVertical: space.xs },
	table: { flexGrow: 1 },
	tableRow: {
		borderBottomColor: color.line,
		borderBottomWidth: 1,
		flexDirection: "row",
	},
	tableHead: { borderBottomColor: color.faint },
	cell: { paddingRight: space.lg, paddingVertical: space.sm, width: 132 },
	cellText: { fontSize: 14, lineHeight: 20 },
	code: {
		backgroundColor: color.code,
		borderColor: color.line,
		borderCurve: "continuous",
		borderRadius: radius.md,
		borderWidth: 1,
		overflow: "hidden",
	},
	codeBar: {
		alignItems: "center",
		flexDirection: "row",
		justifyContent: "space-between",
		paddingHorizontal: space.md,
		paddingTop: space.sm,
	},
	codeText: { ...type.code, color: color.text, padding: space.md },
});

/** Close to the app's greys: code is read, not decorated. */
const toneStyle = StyleSheet.create({
	plain: {},
	comment: { color: color.muted },
	string: { color: "#A8D5A2" },
	number: { color: "#E5C08A" },
	keyword: { color: "#C3A6F0" },
	call: { color: "#8FC1F2" },
});
