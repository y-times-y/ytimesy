import { createContext, memo, useContext, useEffect, useState } from "react";
import { Block, type BlockProps } from "streamdown";
import type { StreamingBlocks } from "./streaming-blocks";

/** Longer than a new word's fade. */
const SETTLES_AFTER_MS = 1_000;

export const StreamingBlocksContext = createContext<StreamingBlocks | null>(
	null,
);

/**
 * A block of a streaming reply. Its new words fade in, each in an element of
 * its own; once the reply has moved on below it, it is drawn as plain text.
 * Kept for the whole reply, those elements and their finished animations took
 * more of the window's memory than anything else in it.
 */
export const SettlingBlock = memo(function SettlingBlock(props: BlockProps) {
	const { animatePlugin, content, index, rehypePlugins } = props;
	const blocks = useContext(StreamingBlocksContext);
	const [settled, setSettled] = useState<string | null>(null);
	const plain = settled === content;
	useEffect(() => {
		if (plain) return;
		const look = setInterval(() => {
			if (blocks && index < blocks.count() - 1) setSettled(content);
		}, SETTLES_AFTER_MS);
		return () => clearInterval(look);
	}, [plain, blocks, content, index]);
	if (!plain || !animatePlugin) return <Block {...props} />;
	return (
		<Block
			{...props}
			animatePlugin={null}
			rehypePlugins={rehypePlugins?.filter(
				(plugin) => plugin !== animatePlugin.rehypePlugin,
			)}
		/>
	);
});
