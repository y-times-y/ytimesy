type Word = { readonly text: string; readonly join?: boolean };
export type RecognizerEvent =
	| { readonly type: "commit"; readonly words: readonly Word[] }
	| { readonly type: "replace"; readonly words: readonly Word[] }
	| {
			readonly type: "partial";
			readonly open: readonly Word[];
			readonly tail: readonly Word[];
	  }
	| { readonly type: "eou" };

export type LiveTranscript = {
	readonly settled: readonly Word[];
	readonly open: readonly Word[];
};
export const EMPTY_TRANSCRIPT: LiveTranscript = { settled: [], open: [] };

export function applyRecognizerEvent(
	transcript: LiveTranscript,
	event: RecognizerEvent,
): LiveTranscript {
	switch (event.type) {
		case "commit":
			return { settled: [...transcript.settled, ...event.words], open: [] };
		case "replace":
			return { settled: event.words, open: [] };
		case "partial":
			return { ...transcript, open: [...event.open, ...event.tail] };
		default:
			return transcript;
	}
}

export function wordsToText(words: readonly Word[]): string {
	return words
		.map((word, index) => (index && !word.join ? ` ${word.text}` : word.text))
		.join("")
		.trim();
}

export function transcriptText({ settled, open }: LiveTranscript): string {
	return wordsToText([...settled, ...open]);
}
