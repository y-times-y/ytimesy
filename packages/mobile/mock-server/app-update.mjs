import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * Small updates as the real service gives them (Expo Updates, protocol 1):
 * e2e/make-updates.sh exports them, one folder each, and a journey picks one.
 */
const FOLDER = process.env.UPDATES ?? join(import.meta.dirname, "../e2e/updates");
const TYPES = { ttf: "font/ttf", png: "image/png", jpg: "image/jpeg", js: "application/javascript", html: "text/html" };
const digest = (way, bytes, as) => createHash(way).update(bytes).digest(as);

export const pickUpdate = (name) => name && { name, id: randomUUID(), createdAt: new Date().toISOString() };

function manifest(picked, runtimeVersion, origin) {
	const folder = join(FOLDER, picked.name);
	const { bundle, assets } = JSON.parse(readFileSync(join(folder, "metadata.json"), "utf8")).fileMetadata.android;
	const asset = (path, contentType, fileExtension) => {
		const bytes = readFileSync(join(folder, path));
		return {
			hash: digest("sha256", bytes, "base64url"),
			key: digest("md5", bytes, "hex"),
			contentType,
			...(fileExtension ? { fileExtension } : {}),
			url: `${origin}/__update/${picked.name}/${path}`,
		};
	};
	return {
		id: picked.id,
		createdAt: picked.createdAt,
		runtimeVersion,
		launchAsset: asset(bundle, "application/javascript"),
		assets: assets.map(({ path, ext }) => asset(path, TYPES[ext] ?? "application/octet-stream", `.${ext}`)),
		metadata: {},
		extra: {},
	};
}

/** True when the request was for an update or one of its files. */
export function answerUpdate(request, url, response, picked) {
	if (url.pathname === "/api/phone/app-update") {
		const headers = { "expo-protocol-version": "1", "expo-sfv-version": "0", "cache-control": "private, max-age=0" };
		if (!picked) {
			response.writeHead(204, headers).end();
			return true;
		}
		const body = JSON.stringify(manifest(picked, request.headers["expo-runtime-version"], `http://${request.headers.host}`));
		response.writeHead(200, { ...headers, "content-type": "multipart/mixed; boundary=update" });
		response.end(`--update\r\ncontent-disposition: form-data; name="manifest"\r\ncontent-type: application/json\r\n\r\n${body}\r\n--update--\r\n`);
		return true;
	}
	if (!url.pathname.startsWith("/__update/")) return false;
	const file = join(FOLDER, decodeURIComponent(url.pathname.slice("/__update/".length)));
	if (!file.startsWith(FOLDER) || !existsSync(file)) response.writeHead(404).end();
	else response.writeHead(200, { "content-type": "application/octet-stream" }).end(readFileSync(file));
	return true;
}
