import type { ApiGatewayV2Event } from './event';

/** What a function returns to an API Gateway HTTP API (payload format 2.0). */
export interface ApiGatewayV2Result {
  statusCode: number;
  /** One string per header. `Set-Cookie` is never here: it goes in `cookies`. */
  headers: Record<string, string>;
  /** One `Set-Cookie` value per entry. */
  cookies: string[];
  body: string;
  isBase64Encoded: boolean;
}

const BODILESS_METHODS = new Set(['GET', 'HEAD']);

/**
 * The `Request` an API Gateway HTTP API event describes.
 *
 * - The URL is `rawPath` and `rawQueryString`, unchanged, on the `host` header (or
 *   `requestContext.domainName`), with the `x-forwarded-proto` scheme (or `https`).
 * - Header values are kept as sent; nothing is split on commas. `x-forwarded-for` is the value
 *   API Gateway set.
 * - `cookies` become one `Cookie` header, joined with `; `.
 * - A base64 body is decoded to bytes; any other body is passed as text. GET and HEAD carry none.
 */
export const toRequest = (event: ApiGatewayV2Event): Request => {
  const headers = new Headers(event.headers);
  if (event.cookies !== undefined && event.cookies.length > 0) {
    headers.set('cookie', event.cookies.join('; '));
  }
  const host = headers.get('host') ?? event.requestContext.domainName;
  const scheme = headers.get('x-forwarded-proto') ?? 'https';
  const query = event.rawQueryString === '' ? '' : `?${event.rawQueryString}`;
  const url = new URL(`${scheme}://${host}${event.rawPath}${query}`);

  const method = event.requestContext.http.method;
  const body =
    event.body === undefined || BODILESS_METHODS.has(method.toUpperCase())
      ? null
      : event.isBase64Encoded
        ? Buffer.from(event.body, 'base64')
        : event.body;
  return new Request(url.href, { method, headers, body });
};

const TEXTUAL_TYPES = new Set(['application/json', 'application/xml', 'application/javascript']);

/**
 * Whether a body of this content type goes to API Gateway as text: `text/*`, `application/json`,
 * `application/*+json`, `application/xml` and `application/javascript`. Anything else, and a
 * body without a content type, goes as base64.
 */
const isTextual = (contentType: string | null): boolean => {
  if (contentType === null) return false;
  const mediaType = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  return (
    mediaType.startsWith('text/') ||
    TEXTUAL_TYPES.has(mediaType) ||
    /^application\/[^/]+\+json$/.test(mediaType)
  );
};

/**
 * The API Gateway HTTP API result for a `Response`: every `Set-Cookie` in `cookies`, every other
 * header as one string, and the body as text if its content type is textual, else base64.
 */
export const toResult = async (res: Response): Promise<ApiGatewayV2Result> => {
  const headers: Record<string, string> = {};
  for (const [name, value] of res.headers) {
    if (name !== 'set-cookie') headers[name] = value;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = bytes.length === 0 || isTextual(res.headers.get('content-type'));
  return {
    statusCode: res.status,
    headers,
    cookies: res.headers.getSetCookie(),
    body: text ? new TextDecoder().decode(bytes) : Buffer.from(bytes).toString('base64'),
    isBase64Encoded: !text,
  };
};
