import { toRequest, toResult } from './apigw';
import { parseEvent } from './event';

/** Handles one HTTP request. */
export type Handler = (req: Request) => Promise<Response>;

/** One structured log line. */
export type LogEntry = Record<string, string | number>;

export interface LoopOptions {
  /** The Runtime API's `host:port`, from `AWS_LAMBDA_RUNTIME_API`. */
  api: string;
  handler: Handler;
  /**
   * Runs once before the first invocation. If it throws, the failure goes to
   * `/runtime/init/error` and the loop stops.
   */
  init?: () => void | Promise<void>;
  /** The `fetch` used to reach the Runtime API. Defaults to the platform's. */
  fetch?: typeof fetch;
  /** Where log entries go. Defaults to one JSON line each on stderr, which Lambda keeps. */
  log?: (entry: LogEntry) => void;
}

/** What the Runtime API takes on `/error` and `/init/error`. */
interface ErrorReport {
  errorType: string;
  errorMessage: string;
}

const RUNTIME_PATH = '/2018-06-01/runtime';
const INTERNAL_ERROR = 'Internal error';
/** The most a function may return to the Runtime API, in bytes. */
export const MAX_RESPONSE_BYTES = 6_291_556;
const RESPONSE_TOO_LARGE: ErrorReport = {
  errorType: 'Function.ResponseSizeTooLarge',
  errorMessage: `The response is over the ${MAX_RESPONSE_BYTES}-byte limit of a Lambda response`,
};
const INVALID_EVENT: ErrorReport = {
  errorType: 'Runtime.InvalidEvent',
  errorMessage: 'The event is not an API Gateway HTTP API (payload format 2.0) event',
};

export const stderrLog = (entry: LogEntry): void => {
  process.stderr.write(`${JSON.stringify(entry)}\n`);
};

/**
 * The error's name, safe for the `Lambda-Runtime-Function-Error-Type` header: only
 * `[A-Za-z0-9._-]` is kept, and an empty result becomes `Error`.
 */
const errorType = (error: Error | undefined): string =>
  (error?.name ?? '').replace(/[^A-Za-z0-9._-]/g, '') || 'Error';

/**
 * The report sent to the Runtime API for a thrown value: the error's name, and its message only
 * if it opts in with an `expose: true` property. Never a stack.
 */
const errorReport = (error: Error | undefined): ErrorReport => ({
  errorType: errorType(error),
  errorMessage:
    error !== undefined && 'expose' in error && error.expose === true
      ? error.message
      : INTERNAL_ERROR,
});

/** The full detail of a thrown value, for the function's own log only. */
const errorDetail = (error: Error | undefined, thrown: string): LogEntry => ({
  errorType: error?.name ?? 'Error',
  errorMessage: error?.message ?? thrown,
  stack: error?.stack ?? '',
});

const refused = (method: string, path: string, status: number): string =>
  `The Lambda Runtime API answered ${status} to ${method} ${path}`;

type Outcome = { ok: true; result: string } | { ok: false; report: ErrorReport };

/**
 * The Lambda Runtime API loop: fetch the next invocation, run the handler on its API Gateway
 * HTTP API event, post the result (or the error), repeat.
 *
 * A result over `MAX_RESPONSE_BYTES` is reported as `Function.ResponseSizeTooLarge`. If the
 * Runtime API refuses a result or error report with a 4xx, that is logged and the loop moves on
 * to the next invocation.
 *
 * It only returns by rejecting, always with an `Error`: when the Runtime API cannot be reached,
 * answers `next` with an error or a post with a 5xx, or when `init` throws.
 */
export const runLoop = async (options: LoopOptions): Promise<never> => {
  const fetchRuntime = options.fetch ?? fetch;
  const log = options.log ?? stderrLog;
  const base = `http://${options.api}${RUNTIME_PATH}`;

  /** Posts to the Runtime API. Returns the status of a 4xx refusal; throws on a 5xx. */
  const post = async (path: string, body: string, type?: string): Promise<number | undefined> => {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (type !== undefined) headers.set('lambda-runtime-function-error-type', type);
    const res = await fetchRuntime(`${base}${path}`, { method: 'POST', body, headers });
    await res.arrayBuffer();
    if (res.status >= 500) throw new Error(refused('POST', path, res.status));
    return res.ok ? undefined : res.status;
  };

  if (options.init !== undefined) {
    try {
      await options.init();
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : undefined;
      log({ level: 'error', message: 'Init failed', ...errorDetail(error, String(thrown)) });
      const report = errorReport(error);
      await post('/init/error', JSON.stringify(report), report.errorType);
      throw error ?? new Error(String(thrown));
    }
  }

  const invoke = async (requestId: string, body: string): Promise<Outcome> => {
    const event = parseEvent(body);
    if (event === undefined) {
      log({ level: 'error', message: INVALID_EVENT.errorMessage, requestId });
      return { ok: false, report: INVALID_EVENT };
    }
    try {
      const result = JSON.stringify(await toResult(await options.handler(toRequest(event))));
      if (Buffer.byteLength(result) > MAX_RESPONSE_BYTES) {
        log({
          level: 'error',
          message: RESPONSE_TOO_LARGE.errorMessage,
          requestId,
          errorType: RESPONSE_TOO_LARGE.errorType,
          bytes: Buffer.byteLength(result),
        });
        return { ok: false, report: RESPONSE_TOO_LARGE };
      }
      return { ok: true, result };
    } catch (thrown) {
      const error = thrown instanceof Error ? thrown : undefined;
      log({
        level: 'error',
        message: 'Invocation failed',
        requestId,
        ...errorDetail(error, String(thrown)),
      });
      return { ok: false, report: errorReport(error) };
    }
  };

  for (;;) {
    // No timeout: `next` blocks until there is an invocation, however long that takes.
    const next = await fetchRuntime(`${base}/invocation/next`, { timeout: false });
    if (!next.ok) throw new Error(refused('GET', '/invocation/next', next.status));
    const requestId = next.headers.get('lambda-runtime-aws-request-id');
    if (requestId === null) {
      throw new Error('The Lambda Runtime API sent an invocation without a request id');
    }
    const traceId = next.headers.get('lambda-runtime-trace-id');
    if (traceId === null) delete process.env['_X_AMZN_TRACE_ID'];
    else process.env['_X_AMZN_TRACE_ID'] = traceId;

    const outcome = await invoke(requestId, await next.text());
    const path = `/invocation/${encodeURIComponent(requestId)}`;
    const status = outcome.ok
      ? await post(`${path}/response`, outcome.result)
      : await post(`${path}/error`, JSON.stringify(outcome.report), outcome.report.errorType);
    if (status !== undefined) {
      log({
        level: 'error',
        message: refused('POST', `${path}/${outcome.ok ? 'response' : 'error'}`, status),
        requestId,
      });
    }
  }
};
