import { APICallError } from "ai";

/** "(actual/limit): 0/0", a limit of zero; "61/60" and "5/0.5" are real limits. */
const ZERO_LIMIT = /\(actual\/limit\):\s*[\d.,]+\/0(?![\d]|[.,]\d)/i;

/**
 * A 429 whose limit for this model is zero: the account may not use the model
 * at all, so waiting changes nothing. A Grok plan answered so was asked five
 * times over 35 seconds, then the person was told to wait a minute
 * (production, 2027-01-01).
 */
export function noModelAllowance(error: unknown): boolean {
	return (
		APICallError.isInstance(error) &&
		error.statusCode === 429 &&
		ZERO_LIMIT.test(
			`${error.message} ${error.responseBody ?? ""}`.slice(0, 4096),
		)
	);
}

/** The same failure, marked so the SDK does not ask again. */
export function withoutRetry(error: APICallError): APICallError {
	return new APICallError({
		message: error.message,
		url: error.url,
		requestBodyValues: error.requestBodyValues,
		statusCode: error.statusCode,
		responseHeaders: error.responseHeaders,
		responseBody: error.responseBody,
		cause: error.cause,
		data: error.data,
		isRetryable: false,
	});
}
