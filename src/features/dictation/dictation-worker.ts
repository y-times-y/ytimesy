import { withNamesSpelled } from "./dictation-words";
import { createDownsampler, SPEECH_SAMPLE_RATE } from "./downsample";
import {
	applyRecognizerEvent,
	EMPTY_TRANSCRIPT,
	type LiveTranscript,
	transcriptText,
} from "./live-transcript";
import {
	createRecognizer,
	type Recognizer,
	type RecognizerChoice,
} from "./recognizer";
import {
	loadModelFile,
	RECOGNIZER_FILE,
	VOICE_DETECTOR_FILE,
} from "./speech-model-files";
import wasmUrl from "./tinyasr.wasm?url";

export type DictationRequest =
	| { readonly type: "prepare" }
	| {
			readonly type: "start";
			readonly sampleRate: number;
			readonly choice: RecognizerChoice;
	  }
	| { readonly type: "audio"; readonly samples: Float32Array }
	| { readonly type: "finish" }
	| { readonly type: "cancel" };
export type DictationReply =
	| { readonly type: "downloading"; readonly percent: number }
	| { readonly type: "ready" }
	| { readonly type: "live"; readonly text: string }
	| { readonly type: "final"; readonly text: string }
	| { readonly type: "failed"; readonly during: "download" | "speech" };

const scope = globalThis as unknown as {
	onmessage: ((event: MessageEvent<DictationRequest>) => void) | null;
	postMessage(message: DictationReply): void;
};

/** The recognizer misses a word that starts with the recording: quiet goes first. */
const QUIET = new Float32Array(SPEECH_SAMPLE_RATE / 2);

type Recording = {
	readonly choice: RecognizerChoice;
	readonly live: ReturnType<Recognizer["openLive"]>;
	readonly downsample: ReturnType<typeof createDownsampler>;
	readonly heard: Float32Array[];
	transcript: LiveTranscript;
};

let recognizer: Promise<Recognizer> | null = null;
let recording: Recording | null = null;

async function loadRecognizer(): Promise<Recognizer> {
	const total = RECOGNIZER_FILE.bytes + VOICE_DETECTOR_FILE.bytes;
	let received = 0;
	let shown = -1;
	const onBytes = (count: number) => {
		received += count;
		const percent = Math.min(99, Math.floor((received / total) * 100));
		if (percent === shown) return;
		shown = percent;
		scope.postMessage({ type: "downloading", percent });
	};
	const [recognizerFile, voiceDetector, module] = await Promise.all([
		loadModelFile(RECOGNIZER_FILE, onBytes),
		loadModelFile(VOICE_DETECTOR_FILE, onBytes),
		fetch(wasmUrl).then((response) => response.arrayBuffer()),
	]);
	const { instance } = await WebAssembly.instantiate(module, {
		env: { now: () => performance.now() / 1000 },
	});
	return createRecognizer(instance, {
		recognizer: recognizerFile,
		voiceDetector,
	});
}

function joined(chunks: readonly Float32Array[]): Float32Array {
	const all = new Float32Array(
		chunks.reduce((length, chunk) => length + chunk.length, 0),
	);
	let at = 0;
	for (const chunk of chunks) {
		all.set(chunk, at);
		at += chunk.length;
	}
	return all;
}

function hear(current: Recording, pcm: Float32Array) {
	current.heard.push(pcm);
	const before = transcriptText(current.transcript);
	current.transcript = current.live
		.push(pcm)
		.reduce(applyRecognizerEvent, current.transcript);
	const text = transcriptText(current.transcript);
	if (text !== before)
		scope.postMessage({
			type: "live",
			text: withNamesSpelled(text, current.choice.words),
		});
}

async function handle(request: DictationRequest) {
	switch (request.type) {
		case "prepare":
			recognizer ??= loadRecognizer();
			await recognizer;
			scope.postMessage({ type: "ready" });
			return;
		case "start": {
			if (!recognizer) return;
			recording?.live.close();
			recording = {
				choice: request.choice,
				live: (await recognizer).openLive(request.choice),
				downsample: createDownsampler(request.sampleRate),
				heard: [],
				transcript: EMPTY_TRANSCRIPT,
			};
			hear(recording, QUIET);
			return;
		}
		case "audio":
			if (recording) hear(recording, recording.downsample(request.samples));
			return;
		case "finish": {
			if (!recording || !recognizer) return;
			const { choice, heard, live, transcript } = recording;
			recording = null;
			live.close();
			const exact = (await recognizer).transcribe(
				joined([...heard, QUIET]),
				choice,
			);
			scope.postMessage({
				type: "final",
				text: withNamesSpelled(
					exact || transcriptText(transcript),
					choice.words,
				),
			});
			return;
		}
		case "cancel":
			recording?.live.close();
			recording = null;
	}
}

/** One request at a time, in the order they came. */
let queue = Promise.resolve();
scope.onmessage = ({ data }) => {
	queue = queue.then(() =>
		handle(data).catch(() => {
			if (data.type === "prepare") recognizer = null;
			recording = null;
			scope.postMessage({
				type: "failed",
				during: data.type === "prepare" ? "download" : "speech",
			});
		}),
	);
};
