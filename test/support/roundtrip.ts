import { expect } from 'bun:test';
import type { ApiGatewayV2Event } from '../../src/event';
import { PNG_BYTES, withMethod } from './events';

/**
 * The event both end-to-end tests send to `test/fixtures/echo-handler.ts`: cookies, a header
 * with commas, a binary body and a query string with a repeated key and encoded characters.
 */
export const roundTripEvent = (): ApiGatewayV2Event =>
  withMethod('POST', {
    rawPath: '/upload',
    rawQueryString: 'tag=a&tag=b%2Cc&q=hello%20world',
    cookies: ['__Host-at=a1', 'csrf=c3'],
    headers: {
      host: 'api.example.test',
      'x-forwarded-proto': 'https',
      'content-type': 'image/png',
      'x-list': 'one, two,three',
    },
    body: Buffer.from(PNG_BYTES).toString('base64'),
    isBase64Encoded: true,
  });

/**
 * Asserts that the echo handler's result for `roundTripEvent()`, as JSON, shows nothing was lost.
 * `headers` may hold more than these (`content-length`, `date`).
 */
export const expectRoundTrip = (resultJson: string): void => {
  expect(JSON.parse(resultJson)).toMatchObject({
    statusCode: 200,
    headers: {
      'content-type': 'application/octet-stream',
      'x-echo-method': 'POST',
      'x-echo-cookie': '__Host-at=a1; csrf=c3',
      'x-echo-list': 'one, two,three',
      'x-echo-query': '?tag=a&tag=b%2Cc&q=hello%20world',
      'x-echo-tags': '["a","b,c"]',
    },
    cookies: ['session=s1; Path=/; Secure; HttpOnly', 'theme=dark; Path=/'],
    body: Buffer.from(PNG_BYTES).toString('base64'),
    isBase64Encoded: true,
  });
};
