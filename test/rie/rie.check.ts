import { expect, it } from 'bun:test';
import { expectRoundTrip, roundTripEvent } from '../support/roundtrip';

/**
 * The round trip again, with the built layer and the bundled echo handler running under the AWS
 * Lambda Runtime Interface Emulator in the `provided.al2023` image (test/rie/Dockerfile). Needs
 * Docker, so `bun test` skips this file (it does not match `*.test.ts`); CI's `rie` job starts the
 * container and runs it with `bun run test:rie`.
 */

const url = process.env['RIE_INVOKE_URL'] ?? '';

it('round-trips through the Runtime Interface Emulator', async () => {
  expect(url).not.toBe('');
  // Twice: the cold start, then a warm invocation in the same runtime process.
  for (let i = 0; i < 2; i += 1) {
    const res = await fetch(url, { method: 'POST', body: JSON.stringify(roundTripEvent()) });
    expect(res.status).toBe(200);
    expectRoundTrip(await res.text());
  }
});
