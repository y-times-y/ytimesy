import { useCallback, useEffect, useRef, useState } from "react";
import { desktopBridge } from "#/domain/desktop-bridge";
import { dictationWords } from "./dictation-words";
import type { DictationReply, DictationRequest } from "./dictation-worker";
import {
	type Microphone,
	microphoneProblem,
	openMicrophone,
} from "./microphone";
import { spokenLanguageFor } from "./speech-model-files";
import {
	type DraftAround,
	draftWithSpoken,
	splitDraftAt,
} from "./spoken-draft";

/** The loaded model holds about 90 MB: it goes when nobody dictates for a while. */
const KEEP_MODEL_MS = 2 * 60_000;
const MAX_RECORDING_MS = 5 * 60_000;

export type DictationState =
	| { readonly kind: "off"; readonly problem?: string }
	| { readonly kind: "preparing"; readonly percent: number | null }
	| { readonly kind: "listening" }
	| { readonly kind: "finishing" };
const OFF: DictationState = { kind: "off" };

type Dictated = { readonly around: DraftAround; text: string };

/**
 * Speech into the draft at the caret. It never sends. Any other change of
 * the draft (typing, sending, another chat) ends it and keeps the draft as is.
 */
export function useDictation({
	draft,
	setDraft,
	textareaRef,
	projectNames,
}: {
	readonly draft: string;
	readonly setDraft: (text: string) => void;
	readonly textareaRef: React.RefObject<HTMLTextAreaElement | null>;
	readonly projectNames: readonly string[];
}) {
	const [state, setState] = useState<DictationState>(OFF);
	const worker = useRef<Worker | null>(null);
	const microphone = useRef<Microphone | null>(null);
	const dictated = useRef<Dictated | null>(null);
	const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
	/** Each start and each end counts up, so a slow start knows it was ended. */
	const attempt = useRef(0);

	const ask = useCallback((request: DictationRequest) => {
		worker.current?.postMessage(request);
	}, []);
	const dropModel = useCallback(() => {
		clearTimeout(timer.current);
		worker.current?.terminate();
		worker.current = null;
	}, []);
	const end = useCallback(
		(problem?: string) => {
			attempt.current += 1;
			void microphone.current?.stop();
			microphone.current = null;
			dictated.current = null;
			ask({ type: "cancel" });
			clearTimeout(timer.current);
			timer.current = setTimeout(dropModel, KEEP_MODEL_MS);
			setState(problem ? { kind: "off", problem } : OFF);
		},
		[ask, dropModel],
	);

	const write = (spoken: string) => {
		const target = dictated.current;
		if (!target) return;
		const next = draftWithSpoken(target.around, spoken);
		target.text = next.text;
		setDraft(next.text);
		requestAnimationFrame(() =>
			textareaRef.current?.setSelectionRange(next.caret, next.caret),
		);
	};

	const stop = async () => {
		const open = microphone.current;
		if (!open) return end();
		microphone.current = null;
		clearTimeout(timer.current);
		setState({ kind: "finishing" });
		await open.stop();
		ask({ type: "finish" });
	};

	const start = async () => {
		attempt.current += 1;
		const mine = attempt.current;
		clearTimeout(timer.current);
		const input = textareaRef.current;
		dictated.current = {
			around: splitDraftAt(draft, input?.selectionStart ?? draft.length),
			text: draft,
		};
		setState({ kind: "preparing", percent: null });
		try {
			let sampleRate: number | null = null;
			const early: Float32Array[] = [];
			const opened = await openMicrophone(
				(samples) => {
					if (sampleRate === null) early.push(samples);
					else ask({ type: "audio", samples });
				},
				() => {
					if (attempt.current === mine) void stop();
				},
			);
			if (attempt.current !== mine) return void opened.stop();
			microphone.current = opened;
			await prepare(mine);
			if (attempt.current !== mine) return;
			ask({
				type: "start",
				sampleRate: opened.sampleRate,
				choice: {
					language: spokenLanguageFor(navigator.language),
					words: dictationWords(projectNames),
				},
			});
			// What was said while the model downloaded counts too.
			for (const samples of early) ask({ type: "audio", samples });
			sampleRate = opened.sampleRate;
			setState({ kind: "listening" });
			timer.current = setTimeout(() => void stop(), MAX_RECORDING_MS);
		} catch (error) {
			if (attempt.current === mine)
				end(
					error instanceof SpeechModelError
						? "The speech model could not load. Try again."
						: microphoneProblem(error, desktopBridge() !== null),
				);
		}
	};

	const prepare = (mine: number) =>
		new Promise<void>((resolve, reject) => {
			worker.current ??= new Worker(
				new URL("./dictation-worker.ts", import.meta.url),
				{ type: "module" },
			);
			const failed = () => {
				dropModel();
				reject(new SpeechModelError());
			};
			worker.current.onerror = failed;
			worker.current.onmessage = ({ data }: MessageEvent<DictationReply>) => {
				if (data.type === "ready") return resolve();
				if (data.type === "failed" && data.during === "download")
					return failed();
				if (attempt.current !== mine) return;
				if (data.type === "downloading")
					setState({ kind: "preparing", percent: data.percent });
				else if (data.type === "failed") end("Dictation stopped. Try again.");
				else {
					write(data.text);
					if (data.type === "final") end();
				}
			};
			ask({ type: "prepare" });
		});

	useEffect(() => {
		if (dictated.current && dictated.current.text !== draft) end();
	}, [draft, end]);
	useEffect(
		() => () => {
			attempt.current += 1;
			void microphone.current?.stop();
			dropModel();
		},
		[dropModel],
	);

	return {
		state,
		toggle: () => {
			if (state.kind === "off") void start();
			else if (state.kind === "listening") void stop();
			else if (state.kind === "preparing") end();
		},
		cancel: () => end(),
	};
}

class SpeechModelError extends Error {}
