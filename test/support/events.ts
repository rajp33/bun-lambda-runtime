import type { ApiGatewayV2Event } from '../../src/event';

const fullEvent = {
  version: '2.0' as const,
  routeKey: '$default',
  rawPath: '/',
  rawQueryString: '',
  headers: { host: 'api.example.test', 'x-forwarded-proto': 'https' },
  requestContext: {
    accountId: '000000000000',
    apiId: 'local',
    domainName: 'api.example.test',
    domainPrefix: 'api',
    http: {
      method: 'GET',
      path: '/',
      protocol: 'HTTP/1.1',
      sourceIp: '203.0.113.7',
      userAgent: 'tests',
    },
    requestId: 'req-1',
    routeKey: '$default',
    stage: '$default',
    time: '02/Dec/2026:10:00:00 +0000',
    timeEpoch: 1796205600000,
  },
  isBase64Encoded: false,
};

/**
 * An API Gateway HTTP API (payload format 2.0) event with every field API Gateway sends, then
 * the overrides.
 */
export const apiGatewayEvent = (overrides: Partial<ApiGatewayV2Event> = {}): ApiGatewayV2Event => ({
  ...structuredClone(fullEvent),
  ...overrides,
});

/** The same event with another HTTP method. */
export const withMethod = (
  method: string,
  overrides: Partial<ApiGatewayV2Event> = {},
): ApiGatewayV2Event =>
  apiGatewayEvent({
    ...overrides,
    requestContext: { ...structuredClone(fullEvent.requestContext), http: { method } },
  });

/** The first bytes of a PNG file: the signature, then an IHDR chunk header. Not valid UTF-8. */
export const PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
  0xff, 0xfe, 0x00, 0x80, 0xc3, 0x28,
]);
