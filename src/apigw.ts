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

/** `http` only when the header says exactly that; every other value is `https`. */
const schemeOf = (proto: string | null): 'http' | 'https' =>
  proto?.toLowerCase() === 'http' ? 'http' : 'https';

/**
 * The `Request` an API Gateway HTTP API event describes.
 *
 * - The URL is `rawPath` and `rawQueryString`, unchanged, on `requestContext.domainName` (not
 *   the client's `Host` header), with the `x-forwarded-proto` scheme when it is exactly `http` or
 *   `https` (any case), and `https` otherwise. Anything else would let a header rewrite the URL.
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
  // API Gateway sets domainName; the Host header is whatever the client sent.
  const host = event.requestContext.domainName;
  const scheme = schemeOf(headers.get('x-forwarded-proto'));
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
 * Whether a body with these headers may go to API Gateway as text: the media type is `text/*`,
 * `application/json`, `application/*+json`, `application/xml` or `application/javascript`; there
 * is no `content-encoding` (or it is `identity`); and the charset is absent or UTF-8. Anything
 * else, and a body without a content type, goes as base64.
 */
const mayBeText = (headers: Headers): boolean => {
  const encoding = headers.get('content-encoding')?.trim().toLowerCase() ?? 'identity';
  const contentType = headers.get('content-type');
  if (encoding !== 'identity' || contentType === null) return false;
  const [type = '', ...parameters] = contentType.split(';');
  const mediaType = type.trim().toLowerCase();
  const textual =
    mediaType.startsWith('text/') ||
    TEXTUAL_TYPES.has(mediaType) ||
    /^application\/[^/]+\+json$/.test(mediaType);
  const charset = parameters
    .map((parameter) => parameter.trim().toLowerCase())
    .find((parameter) => parameter.startsWith('charset='))
    ?.slice('charset='.length)
    .replace(/^"(.*)"$/, '$1');
  return textual && (charset === undefined || charset === 'utf-8' || charset === 'utf8');
};

/** The bytes as UTF-8 text, or `undefined` if they are not valid UTF-8. */
const utf8 = (bytes: Uint8Array): string | undefined => {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/**
 * The API Gateway HTTP API result for a `Response`: every `Set-Cookie` in `cookies`, every other
 * header as one string, and the body as text if it is textual, unencoded UTF-8 (see
 * `mayBeText`), else base64.
 */
export const toResult = async (res: Response): Promise<ApiGatewayV2Result> => {
  const headers: Record<string, string> = {};
  for (const [name, value] of res.headers) {
    if (name !== 'set-cookie') headers[name] = value;
  }
  const bytes = new Uint8Array(await res.arrayBuffer());
  const text = bytes.length === 0 ? '' : mayBeText(res.headers) ? utf8(bytes) : undefined;
  return {
    statusCode: res.status,
    headers,
    cookies: res.headers.getSetCookie(),
    body: text ?? Buffer.from(bytes).toString('base64'),
    isBase64Encoded: text === undefined,
  };
};
