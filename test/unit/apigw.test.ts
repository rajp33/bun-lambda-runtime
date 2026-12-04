import { describe, expect, it } from 'bun:test';
import { toRequest, toResult } from '../../src/apigw';
import { apiGatewayEvent, PNG_BYTES, withMethod } from '../support/events';

const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');

describe('toRequest', () => {
  it('builds the URL from requestContext.domainName, rawPath and rawQueryString', () => {
    const request = toRequest(
      apiGatewayEvent({ rawPath: '/events/e1', rawQueryString: 'a=1&b=2' }),
    );
    expect(request.url).toBe('https://api.example.test/events/e1?a=1&b=2');
    expect(request.method).toBe('GET');
  });

  it('keeps repeated keys and encoded characters of rawQueryString', () => {
    const request = toRequest(
      apiGatewayEvent({
        rawPath: '/search',
        rawQueryString: 'tag=a&tag=b%2Cc&q=hello%20world&amp=%26&plus=1%2B1',
      }),
    );
    const url = new URL(request.url);
    expect(url.search).toBe('?tag=a&tag=b%2Cc&q=hello%20world&amp=%26&plus=1%2B1');
    expect(url.searchParams.getAll('tag')).toEqual(['a', 'b,c']);
    expect(url.searchParams.get('q')).toBe('hello world');
    expect(url.searchParams.get('amp')).toBe('&');
    expect(url.searchParams.get('plus')).toBe('1+1');
  });

  it('has no query when rawQueryString is empty', () => {
    expect(toRequest(apiGatewayEvent({ rawPath: '/health' })).url).toBe(
      'https://api.example.test/health',
    );
  });

  it('prefers requestContext.domainName over the host header', () => {
    const event = apiGatewayEvent({ headers: { host: 'attacker.test' }, rawPath: '/x' });
    expect(toRequest(event).url).toBe('https://api.example.test/x');
  });

  it('uses requestContext.domainName and https without host or proto headers', () => {
    const event = apiGatewayEvent({ headers: {}, rawPath: '/x' });
    event.requestContext.domainName = 'abc123.execute-api.eu-west-1.amazonaws.com';
    expect(toRequest(event).url).toBe('https://abc123.execute-api.eu-west-1.amazonaws.com/x');
  });

  it('uses x-forwarded-proto when API Gateway sets it', () => {
    const event = apiGatewayEvent({ headers: { host: 'h.test', 'x-forwarded-proto': 'http' } });
    expect(toRequest(event).url).toBe('http://api.example.test/');
  });

  it('ignores an x-forwarded-proto that is not http or https, so it cannot rewrite the URL', () => {
    for (const proto of ['https://evil.test/admin#', 'ftp', 'https, http', 'HTTPS://x', '']) {
      const event = apiGatewayEvent({ headers: { 'x-forwarded-proto': proto }, rawPath: '/x' });
      expect(toRequest(event).url).toBe('https://api.example.test/x');
    }
  });

  it('accepts x-forwarded-proto case-insensitively', () => {
    const event = apiGatewayEvent({ headers: { 'x-forwarded-proto': 'HTTP' }, rawPath: '/x' });
    expect(toRequest(event).url).toBe('http://api.example.test/x');
  });

  it('joins cookies into one Cookie header and never sends Set-Cookie', () => {
    const request = toRequest(
      apiGatewayEvent({ cookies: ['__Host-at=a1', '__Host-rt=r2', 'csrf=c3'] }),
    );
    expect(request.headers.get('cookie')).toBe('__Host-at=a1; __Host-rt=r2; csrf=c3');
    expect(request.headers.get('set-cookie')).toBeNull();
  });

  it('has no Cookie header without cookies', () => {
    expect(toRequest(apiGatewayEvent()).headers.get('cookie')).toBeNull();
  });

  it('keeps header values as sent, commas included', () => {
    const request = toRequest(
      apiGatewayEvent({
        headers: {
          host: 'api.example.test',
          accept: 'text/html, application/json;q=0.9',
          'if-modified-since': 'Wed, 02 Dec 2026 10:00:00 GMT',
          'x-forwarded-for': '198.51.100.1, 203.0.113.7',
        },
      }),
    );
    expect(request.headers.get('accept')).toBe('text/html, application/json;q=0.9');
    expect(request.headers.get('if-modified-since')).toBe('Wed, 02 Dec 2026 10:00:00 GMT');
    expect(request.headers.get('x-forwarded-for')).toBe('198.51.100.1, 203.0.113.7');
  });

  it('decodes a base64 body to bytes', async () => {
    const request = toRequest(
      withMethod('POST', {
        headers: { host: 'h.test', 'content-type': 'image/png' },
        body: base64(PNG_BYTES),
        isBase64Encoded: true,
      }),
    );
    expect(request.method).toBe('POST');
    expect(new Uint8Array(await request.arrayBuffer())).toEqual(PNG_BYTES);
  });

  it('passes a text body as is', async () => {
    const request = toRequest(
      withMethod('PUT', {
        body: '{"name":"é"}',
      }),
    );
    expect(await request.text()).toBe('{"name":"é"}');
  });

  it('drops a body on GET and HEAD, which a Request cannot carry', async () => {
    const request = toRequest(apiGatewayEvent({ body: 'ignored' }));
    expect(await request.text()).toBe('');
  });
});

describe('toResult', () => {
  it('returns the status, single-string headers and a text body', async () => {
    const headers = new Headers({ 'content-type': 'text/plain; charset=utf-8' });
    headers.append('vary', 'accept');
    headers.append('vary', 'origin');
    const result = await toResult(new Response('héllo', { status: 201, headers }));
    expect(result).toEqual({
      statusCode: 201,
      headers: { 'content-type': 'text/plain; charset=utf-8', vary: 'accept, origin' },
      cookies: [],
      body: 'héllo',
      isBase64Encoded: false,
    });
  });

  it('moves every Set-Cookie into cookies[]', async () => {
    const headers = new Headers({ 'content-type': 'application/json' });
    headers.append('set-cookie', '__Host-at=a1; Path=/; Secure; HttpOnly');
    headers.append('set-cookie', 'csrf=c3; Expires=Wed, 02 Dec 2026 10:00:00 GMT');
    const result = await toResult(new Response('{}', { headers }));
    expect(result.cookies).toEqual([
      '__Host-at=a1; Path=/; Secure; HttpOnly',
      'csrf=c3; Expires=Wed, 02 Dec 2026 10:00:00 GMT',
    ]);
    expect(result.headers['set-cookie']).toBeUndefined();
  });

  it('base64-encodes a binary body', async () => {
    const result = await toResult(
      new Response(PNG_BYTES, { headers: { 'content-type': 'image/png' } }),
    );
    expect(result.isBase64Encoded).toBe(true);
    expect(new Uint8Array(Buffer.from(result.body, 'base64'))).toEqual(PNG_BYTES);
  });

  it('base64-encodes a body without a content type', async () => {
    const result = await toResult(new Response(PNG_BYTES, { headers: {} }));
    expect(result.isBase64Encoded).toBe(true);
  });

  const textual = [
    'text/html; charset=utf-8',
    'application/json',
    'application/problem+json',
    'application/vnd.api+json; charset=utf-8',
    'application/xml',
    'application/javascript',
    'Application/JSON',
  ];
  for (const contentType of textual) {
    it(`keeps a ${contentType} body as text`, async () => {
      const result = await toResult(
        new Response('{"title":"Not Found"}', {
          status: 404,
          headers: { 'content-type': contentType },
        }),
      );
      expect(result).toMatchObject({ body: '{"title":"Not Found"}', isBase64Encoded: false });
    });
  }

  const binary = ['application/octet-stream', 'image/png', 'application/pdf', 'application/jsonx'];
  for (const contentType of binary) {
    it(`base64-encodes a ${contentType} body`, async () => {
      const result = await toResult(
        new Response('x', { headers: { 'content-type': contentType } }),
      );
      expect(result).toMatchObject({ body: 'eA==', isBase64Encoded: true });
    });
  }

  it('base64-encodes a gzip-encoded JSON body', async () => {
    const gzipped = Bun.gzipSync(new TextEncoder().encode('{"a":1}'));
    const result = await toResult(
      new Response(gzipped, {
        headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' },
      }),
    );
    expect(result.isBase64Encoded).toBe(true);
    expect(new Uint8Array(Buffer.from(result.body, 'base64'))).toEqual(gzipped);
    expect(result.headers['content-encoding']).toBe('gzip');
  });

  it('keeps a body with content-encoding identity as text', async () => {
    const result = await toResult(
      new Response('{}', {
        headers: { 'content-type': 'application/json', 'content-encoding': 'identity' },
      }),
    );
    expect(result).toMatchObject({ body: '{}', isBase64Encoded: false });
  });

  it('base64-encodes a latin-1 text/plain body', async () => {
    const latin1 = new Uint8Array([0x63, 0x61, 0x66, 0xe9]); // "café" in ISO-8859-1
    const result = await toResult(
      new Response(latin1, { headers: { 'content-type': 'text/plain; charset=ISO-8859-1' } }),
    );
    expect(result.isBase64Encoded).toBe(true);
    expect(new Uint8Array(Buffer.from(result.body, 'base64'))).toEqual(latin1);
  });

  it('keeps a body with charset utf-8, in any case and quoted, as text', async () => {
    for (const charset of ['utf-8', 'UTF-8', '"utf-8"']) {
      const result = await toResult(
        new Response('café', { headers: { 'content-type': `text/plain; charset=${charset}` } }),
      );
      expect(result).toMatchObject({ body: 'café', isBase64Encoded: false });
    }
  });

  it('falls back to base64 when a textual body is not valid UTF-8', async () => {
    const bytes = new Uint8Array([0x7b, 0xff, 0xfe, 0x7d]);
    const result = await toResult(
      new Response(bytes, { headers: { 'content-type': 'application/json' } }),
    );
    expect(result.isBase64Encoded).toBe(true);
    expect(new Uint8Array(Buffer.from(result.body, 'base64'))).toEqual(bytes);
  });

  it('returns an empty body for a response without one', async () => {
    const result = await toResult(new Response(null, { status: 204 }));
    expect(result).toEqual({
      statusCode: 204,
      headers: {},
      cookies: [],
      body: '',
      isBase64Encoded: false,
    });
  });

  it('round-trips binary bytes through toRequest and toResult', async () => {
    const request = toRequest(
      withMethod('POST', {
        body: base64(PNG_BYTES),
        isBase64Encoded: true,
      }),
    );
    const result = await toResult(
      new Response(await request.arrayBuffer(), { headers: { 'content-type': 'image/png' } }),
    );
    expect(result.body).toBe(base64(PNG_BYTES));
  });
});
