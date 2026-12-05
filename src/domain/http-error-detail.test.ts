import { describe, expect, it } from "vitest";
import { httpErrorDetail } from "./http-error-detail";

describe("what a failed model request says about itself, safe to log", () => {
	it("gives host, path, status, server, ray id and a short body head", () => {
		expect(
			httpErrorDetail({
				url: "https://origin.ytimesy.com/box/v1/model/messages?x=secret",
				statusCode: 403,
				responseHeaders: { server: "cloudflare", "cf-ray": "abc-IAD" },
				responseBody:
					'{"error":{"type":"permission_error","message":"That model endpoint is not allowed."}}',
			}),
		).toEqual({
			host: "origin.ytimesy.com",
			path: "/box/v1/model/messages",
			status: 403,
			server: "cloudflare",
			cfRay: "abc-IAD",
			bodyHead:
				'{"error":{"type":"permission_error","message":"That model endpoint is not allowed."}}',
		});
	});

	it("never carries a query string, a long token-like string, or more than 160 characters", () => {
		const detail = httpErrorDetail({
			url: "https://api.example.com/v1/messages?key=sk-abc",
			statusCode: 401,
			responseBody: `bad key sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789 ${"x ".repeat(200)}`,
		});
		expect(JSON.stringify(detail)).not.toContain("sk-ant-api03");
		expect(JSON.stringify(detail)).not.toContain("key=sk-abc");
		expect(String(detail.bodyHead).length).toBeLessThanOrEqual(160);
	});

	it("says nothing for an error that is not an HTTP response, and survives odd shapes", () => {
		expect(httpErrorDetail(new Error("boom"))).toEqual({});
		expect(httpErrorDetail(null)).toEqual({});
		expect(
			httpErrorDetail({ statusCode: "nope", url: 5, responseBody: {} }),
		).toEqual({});
		expect(httpErrorDetail({ statusCode: 500 })).toEqual({ status: 500 });
	});
});
