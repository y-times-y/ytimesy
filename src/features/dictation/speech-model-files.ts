const REVISION = "0b8ad96c026b90e3d47e20fa2b3d7b0c87a68239";
const BASE_URL = `https://huggingface.co/TelegramMessenger/TinyASR/resolve/${REVISION}/models`;
/** Named after the revision, so a new model never reads an old copy. */
const CACHE_NAME = `dictation-model-${REVISION.slice(0, 12)}`;

type PinnedFile = {
	readonly url: string;
	readonly bytes: number;
	readonly sha256: string;
};

export const RECOGNIZER_FILE: PinnedFile = {
	url: `${BASE_URL}/en-es-it-pt.tzf.gz`,
	bytes: 32_201_841,
	sha256: "7f2dcfcf16abd076769291aff538afa48ae08697c1ec69b90c7b9896f28b2e20",
};
export const VOICE_DETECTOR_FILE: PinnedFile = {
	url: `${BASE_URL}/silero_vad.onnx.gz`,
	bytes: 1_936_861,
	sha256: "4f4fd094f7d05a852d037c5c190c91fd2c0b87047f4f788da63ad7322e7fbc13",
};

const SPOKEN_LANGUAGES = ["en", "es", "it", "pt"] as const;
export type SpokenLanguage = (typeof SPOKEN_LANGUAGES)[number];

export function spokenLanguageFor(browserLanguage: string): SpokenLanguage {
	const base = browserLanguage.toLowerCase().split("-")[0];
	return SPOKEN_LANGUAGES.find((language) => language === base) ?? "en";
}

async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
	const digest = await crypto.subtle.digest("SHA-256", bytes);
	return Array.from(new Uint8Array(digest), (byte) =>
		byte.toString(16).padStart(2, "0"),
	).join("");
}

async function gunzip(
	bytes: Uint8Array<ArrayBuffer>,
): Promise<Uint8Array<ArrayBuffer>> {
	const stream = new Blob([bytes])
		.stream()
		.pipeThrough(new DecompressionStream("gzip"));
	return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function download(
	file: PinnedFile,
	onBytes: (count: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
	const response = await fetch(file.url, {
		credentials: "omit",
		referrerPolicy: "no-referrer",
	});
	if (!response.ok || !response.body)
		throw new Error(`Speech model download failed (${response.status}).`);
	const bytes = new Uint8Array(file.bytes);
	let received = 0;
	const reader = response.body.getReader();
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		if (received + value.length > file.bytes)
			throw new Error("Speech model download has the wrong size.");
		bytes.set(value, received);
		received += value.length;
		onBytes(value.length);
	}
	if (received !== file.bytes || (await sha256Hex(bytes)) !== file.sha256)
		throw new Error("Speech model download is damaged.");
	return bytes;
}

/** Private windows may refuse storage: the model then downloads each time. */
async function openModelCache(): Promise<Cache | null> {
	try {
		return await caches.open(CACHE_NAME);
	} catch {
		return null;
	}
}

export async function loadModelFile(
	file: PinnedFile,
	onBytes: (count: number) => void,
): Promise<Uint8Array<ArrayBuffer>> {
	const cache = await openModelCache();
	const kept = await cache?.match(file.url);
	if (kept) {
		const bytes = new Uint8Array(await kept.arrayBuffer());
		if ((await sha256Hex(bytes)) === file.sha256) {
			onBytes(bytes.length);
			return gunzip(bytes);
		}
	}
	const bytes = await download(file, onBytes);
	await cache?.put(file.url, new Response(bytes)).catch(() => undefined);
	return gunzip(bytes);
}
