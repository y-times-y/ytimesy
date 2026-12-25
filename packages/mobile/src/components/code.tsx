import { useMemo } from "react";
import { StyleSheet, Text } from "react-native";
import { highlight } from "@/lib/highlight";
import { code } from "@/lib/theme";

/** Code in its colours, inside a `Text` that sets its size. */
export function Code({ text, language }: { text: string; language?: string }) {
	const parts = useMemo(() => highlight(text, language), [text, language]);
	return parts.map((part, index) => (
		// biome-ignore lint/suspicious/noArrayIndexKey: parts follow the text's order
		<Text key={index} style={tone[part.tone]}>
			{part.text}
		</Text>
	));
}

const tone = StyleSheet.create({
	plain: { color: code.plain },
	comment: { color: code.comment },
	string: { color: code.string },
	number: { color: code.number },
	keyword: { color: code.keyword },
	type: { color: code.type },
	call: { color: code.call },
});
