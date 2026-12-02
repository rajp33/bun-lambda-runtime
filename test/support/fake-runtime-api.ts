/**
 * A fake of the AWS Lambda Runtime API (an external boundary) on a free local port. It hands out
 * the queued invocations in order on `GET /2018-06-01/runtime/invocation/next`, records every
 * POST, and answers `next` with 410 once the queue is empty, which ends the runtime's loop.
 */

export interface Invocation {
  requestId: string;
  /** The invocation's JSON body. */
  event: string;
  traceId?: string;
}

export interface Post {
  path: string;
  body: string;
  headers: Headers;
}

export interface FakeRuntimeApi {
  /** `host:port`, as AWS_LAMBDA_RUNTIME_API holds it. */
  api: string;
  posts: Post[];
  /** The paths of every request, in order. */
  requests: string[];
  close: () => Promise<void>;
}

export interface FakeOptions {
  /** The status for a POST to this path; 202 by default. */
  postStatus?: (path: string) => number;
}

export const startFakeRuntimeApi = (
  invocations: Invocation[],
  options: FakeOptions = {},
): FakeRuntimeApi => {
  const queue = [...invocations];
  const posts: Post[] = [];
  const requests: string[] = [];
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: async (req) => {
      const { pathname } = new URL(req.url);
      requests.push(`${req.method} ${pathname}`);
      if (req.method === 'GET' && pathname === '/2018-06-01/runtime/invocation/next') {
        const next = queue.shift();
        if (next === undefined) return new Response('no more invocations', { status: 410 });
        const headers = new Headers({
          'content-type': 'application/json',
          'lambda-runtime-aws-request-id': next.requestId,
          'lambda-runtime-deadline-ms': '4102444800000',
          'lambda-runtime-invoked-function-arn':
            'arn:aws:lambda:eu-west-1:000000000000:function:test',
        });
        if (next.traceId !== undefined) headers.set('lambda-runtime-trace-id', next.traceId);
        return new Response(next.event, { headers });
      }
      if (req.method === 'POST') {
        posts.push({ path: pathname, body: await req.text(), headers: req.headers });
        const status = options.postStatus?.(pathname) ?? 202;
        return Response.json({ status: status < 300 ? 'OK' : 'Rejected' }, { status });
      }
      return new Response('not found', { status: 404 });
    },
  });
  return {
    api: `127.0.0.1:${server.port}`,
    posts,
    requests,
    close: () => server.stop(true),
  };
};
