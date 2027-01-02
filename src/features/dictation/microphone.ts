/** About a tenth of a second at 48 kHz: live words without a message per block. */
const CHUNK_SAMPLES = 4_096;
const CAPTURE_PROCESSOR = `registerProcessor("dictation-capture", class extends AudioWorkletProcessor {
	constructor() { super(); this.chunk = new Float32Array(${CHUNK_SAMPLES}); this.filled = 0; this.port.onmessage = () => { this.send(); this.port.postMessage(null); }; }
	send() { if (this.filled) this.port.postMessage(this.chunk.slice(0, this.filled)); this.filled = 0; }
	process([input]) {
		const channel = input[0];
		if (!channel) return true;
		if (this.filled + channel.length > this.chunk.length) this.send();
		this.chunk.set(channel, this.filled);
		this.filled += channel.length;
		return true;
	}
});`;

export type Microphone = {
	readonly sampleRate: number;
	/** Hands over what is still buffered, then releases the microphone. */
	stop(): Promise<void>;
};

export async function openMicrophone(
	onSamples: (samples: Float32Array) => void,
	onEnded: () => void,
): Promise<Microphone> {
	const stream = await navigator.mediaDevices.getUserMedia({
		audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true },
	});
	const context = new AudioContext();
	const release = () => {
		for (const track of stream.getTracks()) track.stop();
		if (context.state !== "closed") void context.close();
	};
	try {
		const source = URL.createObjectURL(
			new Blob([CAPTURE_PROCESSOR], { type: "text/javascript" }),
		);
		await context.audioWorklet
			.addModule(source)
			.finally(() => URL.revokeObjectURL(source));
		const capture = new AudioWorkletNode(context, "dictation-capture", {
			numberOfOutputs: 0,
			channelCount: 1,
			channelCountMode: "explicit",
		});
		const flushed = Promise.withResolvers<void>();
		capture.port.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
			if (data) onSamples(data);
			else flushed.resolve();
		};
		context.createMediaStreamSource(stream).connect(capture);
		await context.resume();
		stream.getAudioTracks()[0]?.addEventListener("ended", onEnded);
		return {
			sampleRate: context.sampleRate,
			stop: async () => {
				capture.port.postMessage("flush");
				await Promise.race([
					flushed.promise,
					new Promise((resolve) => setTimeout(resolve, 300)),
				]);
				release();
			},
		};
	} catch (error) {
		release();
		throw error;
	}
}

export function microphoneProblem(
	error: unknown,
	inDesktopApp: boolean,
): string {
	const name = error instanceof DOMException ? error.name : "";
	if (name === "NotAllowedError")
		return inDesktopApp
			? "Update ytimesy, then allow the microphone in System Settings."
			: "Allow the microphone to dictate.";
	if (name === "NotFoundError") return "No microphone found.";
	return "The microphone could not start.";
}
