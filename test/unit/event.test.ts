import { describe, expect, it } from 'bun:test';
import {
  isApiGatewayV2Event,
  isRecord,
  isStringArray,
  isStringRecord,
  parseEvent,
} from '../../src/event';
import { apiGatewayEvent } from '../support/events';

describe('isRecord', () => {
  it('accepts plain objects only', () => {
    expect(isRecord({})).toBe(true);
    expect(isRecord({ a: 1 })).toBe(true);
    expect(isRecord(null)).toBe(false);
    expect(isRecord([])).toBe(false);
    expect(isRecord('x')).toBe(false);
    expect(isRecord(1)).toBe(false);
    expect(isRecord(undefined)).toBe(false);
  });
});

describe('isStringRecord', () => {
  it('accepts objects whose values are all strings', () => {
    expect(isStringRecord({})).toBe(true);
    expect(isStringRecord({ a: 'x', b: '' })).toBe(true);
    expect(isStringRecord({ a: 'x', b: 1 })).toBe(false);
    expect(isStringRecord({ a: null })).toBe(false);
    expect(isStringRecord(['x'])).toBe(false);
  });
});

describe('isStringArray', () => {
  it('accepts arrays of strings', () => {
    expect(isStringArray([])).toBe(true);
    expect(isStringArray(['a', 'b'])).toBe(true);
    expect(isStringArray(['a', 1])).toBe(false);
    expect(isStringArray('a')).toBe(false);
    expect(isStringArray({ 0: 'a' })).toBe(false);
  });
});

/** An event whose fields a test can replace with values of any JSON type, or delete. */
type LooseEvent = Record<string, string | number | boolean | object | undefined>;

describe('isApiGatewayV2Event', () => {
  it('accepts a payload 2.0 event', () => {
    expect(isApiGatewayV2Event(apiGatewayEvent())).toBe(true);
    expect(
      isApiGatewayV2Event(
        apiGatewayEvent({ cookies: ['a=1'], body: 'aGk=', isBase64Encoded: true }),
      ),
    ).toBe(true);
  });

  it('accepts an event without headers (API Gateway omits them when there are none)', () => {
    const { headers: _, ...event } = apiGatewayEvent();
    expect(isApiGatewayV2Event(event)).toBe(true);
  });

  const invalid: [string, (event: LooseEvent) => void][] = [
    ['a payload 1.0 event', (e) => (e['version'] = '1.0')],
    ['a missing rawPath', (e) => delete e['rawPath']],
    ['a non-string rawQueryString', (e) => (e['rawQueryString'] = 1)],
    ['a non-string header value', (e) => (e['headers'] = { a: 1 })],
    ['non-string cookies', (e) => (e['cookies'] = [1])],
    ['a non-array cookies', (e) => (e['cookies'] = 'a=1')],
    ['a non-string body', (e) => (e['body'] = {})],
    ['a missing isBase64Encoded', (e) => delete e['isBase64Encoded']],
    ['a missing requestContext', (e) => delete e['requestContext']],
    [
      'a missing http method',
      (e) => (e['requestContext'] = { domainName: 'x', http: { path: '/' } }),
    ],
    ['a missing domainName', (e) => (e['requestContext'] = { http: { method: 'GET' } })],
  ];
  for (const [name, mutate] of invalid) {
    it(`rejects ${name}`, () => {
      const event: LooseEvent = { ...apiGatewayEvent() };
      mutate(event);
      expect(isApiGatewayV2Event(event)).toBe(false);
    });
  }

  it('rejects values that are not objects', () => {
    expect(isApiGatewayV2Event(null)).toBe(false);
    expect(isApiGatewayV2Event('{}')).toBe(false);
    expect(isApiGatewayV2Event([])).toBe(false);
  });
});

describe('parseEvent', () => {
  it('parses an event from JSON text', () => {
    const event = apiGatewayEvent({ rawPath: '/x' });
    expect(parseEvent(JSON.stringify(event))).toEqual(event);
  });

  it('returns undefined for invalid JSON or another event shape', () => {
    expect(parseEvent('{')).toBeUndefined();
    expect(parseEvent('{"Records":[]}')).toBeUndefined();
    expect(parseEvent('null')).toBeUndefined();
  });
});
