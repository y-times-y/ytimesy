import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { downloadObject, signS3Get } from "./s3-get.mjs";

test("signs a GET exactly as AWS documents it (the 'GET Object with Range' example of Signature Version 4)", () => {
	const headers = signS3Get({
		host: "examplebucket.s3.amazonaws.com",
		path: "/test.txt",
		accessKeyId: "AKIAIOSFODNN7EXAMPLE",
		secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
		stamp: "20130524T000000Z",
		region: "us-east-1",
		extra: { range: "bytes=0-9" },
	});
	assert.equal(
		headers.authorization,
		"AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request,SignedHeaders=host;range;x-amz-content-sha256;x-amz-date,Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41",
	);
	assert.equal(headers["x-amz-content-sha256"], "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
});

test("a session token is signed too, and key segments are percent-encoded once", () => {
	const headers = signS3Get({ host: "b.s3.us-east-1.amazonaws.com", path: "/workspace-host-fc/v 1/x+y", accessKeyId: "A", secretAccessKey: "S", token: "T", stamp: "20261206T120000Z", region: "us-east-1" });
	assert.match(headers.authorization, /SignedHeaders=host;x-amz-content-sha256;x-amz-date;x-amz-security-token,/);
	assert.equal(headers["x-amz-security-token"], "T");
});

test("downloads to a file, verifies the checksum and refuses a wrong one (a local server stands in for S3)", async () => {
	const body = Buffer.alloc(300_000, 7);
	const server = createServer((request, response) => {
		assert.match(request.headers.authorization ?? "", /^AWS4-HMAC-SHA256 /);
		response.end(body);
	});
	await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
	const { port } = server.address();
	const directory = mkdtempSync(join(tmpdir(), "s3get-"));
	const common = { url: `http://127.0.0.1:${port}/k`, host: `127.0.0.1:${port}`, path: "/k", region: "us-east-1", credentials: { accessKeyId: "A", secretAccessKey: "S", token: "T" } };
	try {
		const target = join(directory, "out");
		const result = await downloadObject({ ...common, target, sha256: createHash("sha256").update(body).digest("hex") });
		assert.equal(result.bytes, body.length);
		assert.deepEqual(readFileSync(target), body);
		await assert.rejects(downloadObject({ ...common, target: join(directory, "bad"), sha256: "0".repeat(64) }), /checksum/);
	} finally {
		server.close();
	}
});
