import type { RecognizerEvent } from "./live-transcript";
import { wordsToText } from "./live-transcript";
import type { SpokenLanguage } from "./speech-model-files";

/** The parts of tinyasr's C API (include/tinyasr.h) dictation calls. */
type TinyasrExports = {
	readonly memory: WebAssembly.Memory;
	tinyasr_alloc(bytes: number): number;
	tinyasr_dealloc(pointer: number, bytes: number): void;
	tinyasr_clock(): number;
	tinyasr_load(
		recognizer: number,
		recognizerBytes: number,
		voiceDetector: number,
		voiceDetectorBytes: number,
		error: number,
		errorBytes: number,
	): number;
	tinyasr_session_new(
		models: number,
		language: number,
		clock: number,
		beam: number,
		lowCpu: number,
		error: number,
		errorBytes: number,
	): number;
	tinyasr_session_set_context(
		session: number,
		title: number,
		description: number,
		caption: number,
		score: number,
	): void;
	tinyasr_session_push(session: number, pcm: number, samples: number): number;
	tinyasr_session_free(session: number): void;
	tinyasr_file_new(
		models: number,
		language: number,
		beam: number,
		error: number,
		errorBytes: number,
	): number;
	tinyasr_file_set_context(
		file: number,
		title: number,
		description: number,
		caption: number,
		score: number,
	): void;
	tinyasr_file_push(file: number, pcm: number, samples: number): void;
	tinyasr_file_finish(file: number): void;
	tinyasr_file_next(file: number): number;
	tinyasr_file_free(file: number): void;
};

const ERROR_BYTES = 512;
const LIVE_BEAM = 1;
const FINAL_BEAM = 4;
/** Above tinyasr's 1.5: 24 spoken coding prompts had 7 wrong words per 100 instead of 10. */
const WORD_LIST_SCORE = 2.2;

export type Recognizer = ReturnType<typeof createRecognizer>;
export type RecognizerChoice = {
	readonly language: SpokenLanguage;
	readonly words: string;
};

export function createRecognizer(
	instance: WebAssembly.Instance,
	modelFiles: {
		readonly recognizer: Uint8Array;
		readonly voiceDetector: Uint8Array;
	},
) {
	const wasm = instance.exports as unknown as TinyasrExports;
	const bytesAt = () => new Uint8Array(wasm.memory.buffer);

	function readText(pointer: number): string {
		const memory = bytesAt();
		return new TextDecoder().decode(
			memory.slice(pointer, memory.indexOf(0, pointer)),
		);
	}
	function withBytes<T>(bytes: Uint8Array, use: (pointer: number) => T): T {
		const pointer = wasm.tinyasr_alloc(bytes.length);
		bytesAt().set(bytes, pointer);
		try {
			return use(pointer);
		} finally {
			wasm.tinyasr_dealloc(pointer, bytes.length);
		}
	}
	const withText = <T>(text: string, use: (pointer: number) => T) =>
		withBytes(new TextEncoder().encode(`${text}\0`), use);
	const withSamples = <T>(pcm: Float32Array, use: (pointer: number) => T) =>
		withBytes(new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength), use);
	/** Runs a call that answers 0 and a reason when it fails. */
	const orThrow = (call: (error: number) => number) =>
		withBytes(new Uint8Array(ERROR_BYTES), (error) => {
			const handle = call(error);
			if (!handle) throw new Error(readText(error) || "tinyasr failed.");
			return handle;
		});

	const models = withBytes(modelFiles.recognizer, (recognizer) =>
		withBytes(modelFiles.voiceDetector, (voiceDetector) =>
			orThrow((error) =>
				wasm.tinyasr_load(
					recognizer,
					modelFiles.recognizer.length,
					voiceDetector,
					modelFiles.voiceDetector.length,
					error,
					ERROR_BYTES,
				),
			),
		),
	);

	function openLive({ language, words }: RecognizerChoice) {
		const session = withText(language, (code) =>
			orThrow((error) =>
				wasm.tinyasr_session_new(
					models,
					code,
					wasm.tinyasr_clock(),
					LIVE_BEAM,
					0,
					error,
					ERROR_BYTES,
				),
			),
		);
		withText(words, (list) =>
			wasm.tinyasr_session_set_context(session, list, 0, 0, WORD_LIST_SCORE),
		);
		return {
			push: (pcm: Float32Array): readonly RecognizerEvent[] =>
				JSON.parse(
					readText(
						withSamples(pcm, (samples) =>
							wasm.tinyasr_session_push(session, samples, pcm.length),
						),
					),
				),
			close: () => wasm.tinyasr_session_free(session),
		};
	}

	/** The slower, more exact pass over everything that was said. */
	function transcribe(
		pcm: Float32Array,
		{ language, words }: RecognizerChoice,
	): string {
		const file = withText(language, (code) =>
			orThrow((error) =>
				wasm.tinyasr_file_new(models, code, FINAL_BEAM, error, ERROR_BYTES),
			),
		);
		try {
			withText(words, (list) =>
				wasm.tinyasr_file_set_context(file, list, 0, 0, WORD_LIST_SCORE),
			);
			withSamples(pcm, (samples) =>
				wasm.tinyasr_file_push(file, samples, pcm.length),
			);
			wasm.tinyasr_file_finish(file);
			const spoken: { text: string; join?: boolean }[] = [];
			for (;;) {
				const piece = wasm.tinyasr_file_next(file);
				if (!piece) return wordsToText(spoken);
				spoken.push(...JSON.parse(readText(piece)));
			}
		} finally {
			wasm.tinyasr_file_free(file);
		}
	}

	return { openLive, transcribe };
}
