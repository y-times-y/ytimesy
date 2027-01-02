export const SPEECH_SAMPLE_RATE = 16_000;

/** Averages microphone samples down to the recognizer's rate, across chunk edges. */
export function createDownsampler(inputRate: number) {
	const ratio = inputRate / SPEECH_SAMPLE_RATE;
	let sum = 0;
	let count = 0;
	let position = 0;
	return (input: Float32Array): Float32Array => {
		const output: number[] = [];
		for (const sample of input) {
			sum += sample;
			count += 1;
			position += 1;
			if (position < ratio) continue;
			position -= ratio;
			output.push(sum / count);
			sum = 0;
			count = 0;
		}
		return Float32Array.from(output);
	};
}
