// A dependency-free S3 GET for a host with an instance role (no AWS CLI on the host): Signature Version 4,
// streamed to a file, checked against a sha256. The workspace host's role may read one prefix of the release bucket.
import { createHash, createHmac } from "node:crypto";
import { createWriteStream, renameSync, rmSync } from "node:fs";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const sha = (data) => createHash("sha256").update(data).digest("hex");
const hmac = (key, data) => createHmac("sha256", key).update(data).digest();
const EMPTY_SHA = sha("");

const encodeSegment = (segment) => encodeURIComponent(segment).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);
/** An object key as the canonical URI S3 wants: each segment encoded once, slashes kept. */
export const canonicalPath = (path) => path.split("/").map(encodeSegment).join("/");

/** The headers of a signed GET (no query string). `stamp` is YYYYMMDDTHHMMSSZ; `extra` are more signed headers (lower case). */
export function signS3Get({ host, path, accessKeyId, secretAccessKey, token, stamp, region, extra = {} }) {
	const day = stamp.slice(0, 8);
	const headers = { host, "x-amz-content-sha256": EMPTY_SHA, "x-amz-date": stamp, ...extra, ...(token ? { "x-amz-security-token": token } : {}) };
	const names = Object.keys(headers).sort();
	const canonical = ["GET", canonicalPath(path), "", names.map((name) => `${name}:${headers[name]}\n`).join(""), names.join(";"), EMPTY_SHA].join("\n");
	const scope = `${day}/${region}/s3/aws4_request`;
	const key = hmac(hmac(hmac(hmac(`AWS4${secretAccessKey}`, day), region), "s3"), "aws4_request");
	const signature = createHmac("sha256", key).update(["AWS4-HMAC-SHA256", stamp, scope, sha(canonical)].join("\n")).digest("hex");
	const { host: _host, ...sent } = headers;
	return { ...sent, authorization: `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope},SignedHeaders=${names.join(";")},Signature=${signature}` };
}

const amzStamp = (now) => new Date(now).toISOString().replace(/[-:]|\.\d{3}/g, "");

/** Streams one object to `target` (written beside it first, then renamed) and checks its sha256. */
export async function downloadObject({ url, host, path, region, credentials, target, sha256, fetcher = fetch, now = Date.now }) {
	const headers = signS3Get({ host, path, region, stamp: amzStamp(now()), ...credentials });
	const response = await fetcher(url, { headers });
	if (!response.ok || !response.body) throw new Error(`GET ${path} answered ${response.status}`);
	const partial = `${target}.partial`;
	const hash = createHash("sha256");
	let bytes = 0;
	try {
		const source = Readable.fromWeb(response.body);
		source.on("data", (chunk) => {
			hash.update(chunk);
			bytes += chunk.length;
		});
		await pipeline(source, createWriteStream(partial));
		if (sha256 && hash.digest("hex") !== sha256) throw new Error(`${path}: the downloaded file does not match its checksum`);
		renameSync(partial, target);
		return { bytes };
	} catch (error) {
		rmSync(partial, { force: true });
		throw error;
	}
}

/** The instance role's credentials from the metadata service (IMDSv2; the template allows one hop). */
export async function instanceCredentials(fetcher = fetch) {
	const base = "http://169.254.169.254/latest";
	const token = await (await fetcher(`${base}/api/token`, { method: "PUT", headers: { "x-aws-ec2-metadata-token-ttl-seconds": "300" } })).text();
	const headers = { "x-aws-ec2-metadata-token": token };
	const role = (await (await fetcher(`${base}/meta-data/iam/security-credentials/`, { headers })).text()).trim().split("\n")[0];
	const body = await (await fetcher(`${base}/meta-data/iam/security-credentials/${role}`, { headers })).json();
	return { accessKeyId: body.AccessKeyId, secretAccessKey: body.SecretAccessKey, token: body.Token };
}
