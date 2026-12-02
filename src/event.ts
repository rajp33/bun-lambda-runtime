/**
 * The event-parsing boundary: the one place where values of unknown shape (the Runtime API's
 * JSON) are narrowed to typed events, with hand-written type guards.
 */

/**
 * The fields of an API Gateway HTTP API event (payload format 2.0) that this runtime reads.
 * API Gateway sends more; they are ignored. See
 * https://docs.aws.amazon.com/apigateway/latest/developerguide/http-api-develop-integrations-lambda.html
 */
export interface ApiGatewayV2Event {
  version: '2.0';
  /** The request path, without the query string. */
  rawPath: string;
  /** The query string as the client sent it, without the `?`. */
  rawQueryString: string;
  /** Lower-cased header names. API Gateway joins repeated headers with commas. */
  headers?: Record<string, string>;
  /** The request's cookies, one per entry. API Gateway moves them out of the `Cookie` header. */
  cookies?: string[];
  requestContext: {
    domainName: string;
    http: { method: string };
  };
  body?: string;
  isBase64Encoded: boolean;
}

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

export const isStringRecord = (value: unknown): value is Record<string, string> =>
  isRecord(value) && Object.values(value).every((entry) => typeof entry === 'string');

export const isStringArray = (value: unknown): value is string[] =>
  Array.isArray(value) && value.every((entry) => typeof entry === 'string');

const isRequestContext = (value: unknown): value is ApiGatewayV2Event['requestContext'] =>
  isRecord(value) &&
  typeof value['domainName'] === 'string' &&
  isRecord(value['http']) &&
  typeof value['http']['method'] === 'string';

export const isApiGatewayV2Event = (value: unknown): value is ApiGatewayV2Event =>
  isRecord(value) &&
  value['version'] === '2.0' &&
  typeof value['rawPath'] === 'string' &&
  typeof value['rawQueryString'] === 'string' &&
  (value['headers'] === undefined || isStringRecord(value['headers'])) &&
  (value['cookies'] === undefined || isStringArray(value['cookies'])) &&
  isRequestContext(value['requestContext']) &&
  (value['body'] === undefined || typeof value['body'] === 'string') &&
  typeof value['isBase64Encoded'] === 'boolean';

/** The event in a Runtime API invocation's JSON body, or `undefined` if it is not one. */
export const parseEvent = (json: string): ApiGatewayV2Event | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(json);
  } catch {
    return undefined;
  }
  return isApiGatewayV2Event(value) ? value : undefined;
};
