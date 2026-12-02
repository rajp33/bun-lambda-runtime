import { afterEach, describe, expect, it } from 'bun:test';
import { join } from 'node:path';
import { serve } from '../../src/index';
import { startFakeRuntimeApi, type FakeRuntimeApi } from '../support/fake-runtime-api';
import { expectRoundTrip, roundTripEvent } from '../support/roundtrip';

const HANDLER = join(import.meta.dir, '../fixtures/echo-handler.ts');

let fake: FakeRuntimeApi | undefined;
afterEach(async () => {
  await fake?.close();
  fake = undefined;
});

describe('serve, in a real bun process', () => {
  it('round-trips cookies, a comma header, a binary body and a repeated-key query', async () => {
    fake = startFakeRuntimeApi([{ requestId: 'e2e-1', event: JSON.stringify(roundTripEvent()) }]);
    const child = Bun.spawn([process.execPath, HANDLER], {
      env: { PATH: process.env['PATH'] ?? '', AWS_LAMBDA_RUNTIME_API: fake.api },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    // The fake answers the second `next` with 410; the runtime then logs and exits with 1.
    const [code, stderr] = await Promise.all([child.exited, new Response(child.stderr).text()]);

    expect(fake.posts.map((post) => post.path)).toEqual([
      '/2018-06-01/runtime/invocation/e2e-1/response',
    ]);
    expectRoundTrip(fake.posts[0]?.body ?? '');
    expect(code).toBe(1);
    expect(stderr).toContain('The Lambda Runtime API answered 410');
  });
});

describe('serve, outside Lambda', () => {
  it('does nothing without AWS_LAMBDA_RUNTIME_API', () => {
    const saved = process.env['AWS_LAMBDA_RUNTIME_API'];
    delete process.env['AWS_LAMBDA_RUNTIME_API'];
    try {
      expect(serve(async () => new Response(''))).toBe(false);
    } finally {
      if (saved !== undefined) process.env['AWS_LAMBDA_RUNTIME_API'] = saved;
    }
  });
});
