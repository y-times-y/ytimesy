import { describe, expect, it } from "vitest";
import {
	ANALYTICS_OPT_IN_COUNTRIES,
	analyticsOptInRequest,
	replayConsentRequest,
	requestCountry,
	STRICT_PRIVACY_COUNTRIES,
	strictPrivacyCountry,
	strictPrivacyRequest,
	visitorCountry,
} from "./privacy-region";

describe("privacy region", () => {
	it("covers the EU 27, the EEA, the UK and Switzerland", () => {
		expect(STRICT_PRIVACY_COUNTRIES.size).toBe(27 + 3 + 2);
		for (const country of ["DE", "FR", "IE", "NO", "IS", "LI", "GB", "CH"])
			expect(strictPrivacyCountry(country)).toBe(true);
		// Training's default does not change in the analytics-only regions.
		for (const country of ["TR", "KR"])
			expect(strictPrivacyCountry(country)).toBe(false);
	});

	it("waits for analytics consent there and in Turkey and South Korea", () => {
		expect(ANALYTICS_OPT_IN_COUNTRIES.size).toBe(27 + 3 + 2 + 2);
		for (const country of ["DE", "GB", "CH", "TR", "KR"])
			expect(
				analyticsOptInRequest({
					headers: new Headers({ "CF-IPCountry": country }),
				}),
			).toBe(true);
	});

	it("is off elsewhere, and when the country is unknown", () => {
		for (const country of ["US", "CA", "IN", "JP", "XX", "T1", "", null])
			expect(strictPrivacyCountry(country)).toBe(false);
		expect(strictPrivacyCountry(undefined)).toBe(false);
	});

	it("ignores case and spaces", () => {
		expect(strictPrivacyCountry(" de ")).toBe(true);
	});

	it("reads CF-IPCountry, then request.cf.country", () => {
		expect(
			requestCountry({ headers: new Headers({ "CF-IPCountry": "GB" }) }),
		).toBe("GB");
		expect(
			requestCountry({ headers: new Headers(), cf: { country: "FR" } }),
		).toBe("FR");
		expect(requestCountry({ headers: new Headers() })).toBeNull();
	});

	it("waits for analytics consent in Quebec, not the rest of Canada", () => {
		const canada = (regionCode?: string) => ({
			headers: new Headers({ "CF-IPCountry": "CA" }),
			cf: { country: "CA", regionCode },
		});
		expect(analyticsOptInRequest(canada("QC"))).toBe(true);
		expect(analyticsOptInRequest(canada("qc"))).toBe(true);
		expect(analyticsOptInRequest(canada("ON"))).toBe(false);
		expect(analyticsOptInRequest(canada())).toBe(false);
		// A QC region code outside Canada is not Quebec.
		expect(
			analyticsOptInRequest({
				headers: new Headers({ "CF-IPCountry": "US" }),
				cf: { regionCode: "QC" },
			}),
		).toBe(false);
		expect(analyticsOptInRequest({ headers: new Headers() })).toBe(false);
		// Quebec keeps training's ordinary default.
		expect(strictPrivacyRequest(canada("QC"))).toBe(false);
	});
});

describe("replay consent states", () => {
	const us = (regionCode?: string, country = "US") => ({
		headers: new Headers({ "CF-IPCountry": country }),
		cf: regionCode ? { regionCode } : undefined,
	});

	it("is California, Florida and Illinois, in the US only", () => {
		for (const state of ["CA", "FL", "IL", "il"])
			expect(replayConsentRequest(us(state))).toBe(true);
		for (const state of ["TX", "NY", "PA", "WA"])
			expect(replayConsentRequest(us(state))).toBe(false);
		// Canadian "CA" is a country, and Illinois' code means nothing outside the US.
		expect(replayConsentRequest(us("FL", "CA"))).toBe(false);
		expect(replayConsentRequest(us(undefined))).toBe(false);
		expect(replayConsentRequest({ headers: new Headers() })).toBe(false);
	});
});

describe("the country product analytics saves", () => {
	const from = (country: string) =>
		visitorCountry({ headers: new Headers({ "CF-IPCountry": country }) });

	it("is the two-letter code, and nothing finer", () => {
		expect(from("in")).toBe("IN");
		expect(
			visitorCountry({
				headers: new Headers(),
				cf: { country: "CA", regionCode: "QC", city: "Montreal" },
			}),
		).toBe("CA");
	});

	it("is nothing when unknown, for Tor, or for anything that is not a code", () => {
		for (const country of ["XX", "T1", "", "India", "<b>"])
			expect(from(country)).toBeNull();
		expect(visitorCountry({ headers: new Headers() })).toBeNull();
	});
});
