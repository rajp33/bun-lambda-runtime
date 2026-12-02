import { afterEach, describe, expect, it } from 'bun:test';
import { runLoop } from '../../src/loop';
import { apiGatewayEvent } from '../support/events';
import { startFakeRuntimeApi, type FakeRuntimeApi } from '../support/fake-runtime-api';

let fake: FakeRuntimeApi | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

const event = (rawPath: string): string => JSON.stringify(apiGatewayEvent({ rawPath }));

/** Why the loop stopped: it only ever ends by rejecting with an `Error`. */
const stopped = (loop: Promise<never>): Promise<Error> => loop.catch((error: Error) => error);

/** A log that keeps its entries, so that tests stay quiet and can assert on them. */
const memoryLog = () => {
  const entries: Record<string, string | number>[] = [];
  return { entries, log: (entry: Record<string, string | number>) => entries.push(entry) };
};

describe('runLoop', () => {
  it('processes invocations in order and posts each result', async () => {
    fake = startFakeRuntimeApi([
      { requestId: 'r1', event: event('/one') },
      { requestId: 'r2', event: event('/two') },
    ]);
    const seen: string[] = [];
    const { log } = memoryLog();
    const loop = runLoop({
      api: fake.api,
      log,
      handler: async (req) => {
        seen.push(new URL(req.url).pathname);
        return new Response(`hi ${new URL(req.url).pathname}`, {
          headers: { 'content-type': 'text/plain' },
        });
      },
    });
    // The fake answers the third `next` with 410, which ends the loop.
    expect((await stopped(loop)).message).toContain('410');

    expect(seen).toEqual(['/one', '/two']);
    expect(fake.requests).toEqual([
      'GET /2018-06-01/runtime/invocation/next',
      'POST /2018-06-01/runtime/invocation/r1/response',
      'GET /2018-06-01/runtime/invocation/next',
      'POST /2018-06-01/runtime/invocation/r2/response',
      'GET /2018-06-01/runtime/invocation/next',
    ]);
    for (const [index, body] of ['hi /one', 'hi /two'].entries()) {
      expect(JSON.parse(fake.posts[index]?.body ?? '')).toEqual({
        statusCode: 200,
        headers: { 'content-type': 'text/plain' },
        cookies: [],
        body,
        isBase64Encoded: false,
      });
    }
  });

  it('reports a handler error to /error without its message, then carries on', async () => {
    fake = startFakeRuntimeApi([
      { requestId: 'r1', event: event('/boom') },
      { requestId: 'r2', event: event('/ok') },
    ]);
    const { entries, log } = memoryLog();
    const loop = runLoop({
      api: fake.api,
      log,
      handler: async (req) => {
        if (req.url.endsWith('/boom')) throw new TypeError('password=hunter2 in connection string');
        return new Response('ok');
      },
    });
    await stopped(loop);

    expect(fake.posts.map((post) => post.path)).toEqual([
      '/2018-06-01/runtime/invocation/r1/error',
      '/2018-06-01/runtime/invocation/r2/response',
    ]);
    const [error] = fake.posts;
    expect(JSON.parse(error?.body ?? '')).toEqual({
      errorType: 'TypeError',
      errorMessage: 'Internal error',
    });
    expect(error?.body).not.toContain('hunter2');
    expect(error?.headers.get('lambda-runtime-function-error-type')).toBe('TypeError');
    // The function's own log keeps the detail.
    expect(entries.find((entry) => entry['requestId'] === 'r1')).toMatchObject({
      level: 'error',
      requestId: 'r1',
      errorType: 'TypeError',
      errorMessage: 'password=hunter2 in connection string',
    });
  });

  it('includes the message of an error that opts in with expose: true', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'r1', event: event('/') }]);
    const { log } = memoryLog();
    await runLoop({
      api: fake.api,
      log,
      handler: async () => {
        throw Object.assign(new RangeError('page must be positive'), { expose: true });
      },
    }).catch(() => undefined);
    expect(JSON.parse(fake.posts[0]?.body ?? '')).toEqual({
      errorType: 'RangeError',
      errorMessage: 'page must be positive',
    });
  });

  it('reports a thrown non-Error value without its content', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'r1', event: event('/') }]);
    const { log } = memoryLog();
    await runLoop({
      api: fake.api,
      log,
      handler: () => Promise.reject('secret string'),
    }).catch(() => undefined);
    expect(JSON.parse(fake.posts[0]?.body ?? '')).toEqual({
      errorType: 'Error',
      errorMessage: 'Internal error',
    });
  });

  it('reports an event that is not an API Gateway HTTP API event', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'r1', event: '{"Records":[]}' }]);
    const { log } = memoryLog();
    let called = false;
    await runLoop({
      api: fake.api,
      log,
      handler: async () => {
        called = true;
        return new Response('');
      },
    }).catch(() => undefined);
    expect(called).toBe(false);
    expect(fake.posts[0]?.path).toBe('/2018-06-01/runtime/invocation/r1/error');
    expect(JSON.parse(fake.posts[0]?.body ?? '')).toEqual({
      errorType: 'Runtime.InvalidEvent',
      errorMessage: 'The event is not an API Gateway HTTP API (payload format 2.0) event',
    });
  });

  it('reports an init failure to /init/error and stops', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'r1', event: event('/') }]);
    const { entries, log } = memoryLog();
    const loop = runLoop({
      api: fake.api,
      log,
      init: async () => {
        throw new Error('cannot read config: token=abc');
      },
      handler: async () => new Response('never'),
    });
    expect((await stopped(loop)).message).toBe('cannot read config: token=abc');
    expect(fake.requests).toEqual(['POST /2018-06-01/runtime/init/error']);
    expect(JSON.parse(fake.posts[0]?.body ?? '')).toEqual({
      errorType: 'Error',
      errorMessage: 'Internal error',
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      level: 'error',
      message: 'Init failed',
      errorMessage: 'cannot read config: token=abc',
    });
  });

  it('runs init once before the first invocation', async () => {
    fake = startFakeRuntimeApi([
      { requestId: 'r1', event: event('/') },
      { requestId: 'r2', event: event('/') },
    ]);
    const { log } = memoryLog();
    const calls: string[] = [];
    await runLoop({
      api: fake.api,
      log,
      init: () => {
        calls.push('init');
      },
      handler: async () => {
        calls.push('handler');
        return new Response('');
      },
    }).catch(() => undefined);
    expect(calls).toEqual(['init', 'handler', 'handler']);
  });

  it('sets _X_AMZN_TRACE_ID from Lambda-Runtime-Trace-Id for each invocation', async () => {
    const traceId = 'Root=1-5759e988-bd862e3fe1be46a994272793;Parent=53995c3f42cd8ad8;Sampled=1';
    fake = startFakeRuntimeApi([
      { requestId: 'r1', event: event('/'), traceId },
      { requestId: 'r2', event: event('/') },
    ]);
    const { log } = memoryLog();
    const seen: (string | undefined)[] = [];
    await runLoop({
      api: fake.api,
      log,
      handler: async () => {
        seen.push(process.env['_X_AMZN_TRACE_ID']);
        return new Response('');
      },
    }).catch(() => undefined);
    expect(seen).toEqual([traceId, undefined]);
  });

  it('uses the fetch it is given', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'r1', event: event('/') }]);
    const { log } = memoryLog();
    const urls: string[] = [];
    const tracking: typeof fetch = Object.assign(
      (input: string | URL | Request, init?: RequestInit) => {
        urls.push(input instanceof Request ? input.url : input.toString());
        return fetch(input, init);
      },
      { preconnect: fetch.preconnect },
    );
    await runLoop({
      api: fake.api,
      log,
      fetch: tracking,
      handler: async () => new Response(''),
    }).catch(() => undefined);
    expect(urls).toEqual([
      `http://${fake.api}/2018-06-01/runtime/invocation/next`,
      `http://${fake.api}/2018-06-01/runtime/invocation/r1/response`,
      `http://${fake.api}/2018-06-01/runtime/invocation/next`,
    ]);
  });

  it('rejects when the Runtime API cannot be reached', async () => {
    const closed = startFakeRuntimeApi([]);
    const api = closed.api;
    await closed.close();
    const { log } = memoryLog();
    const error = await stopped(runLoop({ api, log, handler: async () => new Response('') }));
    expect(error).toBeInstanceOf(Error);
  });
});
