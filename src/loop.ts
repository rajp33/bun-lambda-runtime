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
const INVALID_EVENT: ErrorReport = {
  errorType: 'Runtime.InvalidEvent',
  errorMessage: 'The event is not an API Gateway HTTP API (payload format 2.0) event',
};

export const stderrLog = (entry: LogEntry): void => {
  process.stderr.write(`${JSON.stringify(entry)}\n`);
};

/**
 * The report sent to the Runtime API for a thrown value: the error's name, and its message only
 * if it opts in with an `expose: true` property. Never a stack.
 */
const errorReport = (error: Error | undefined): ErrorReport => ({
  errorType: error?.name ?? 'Error',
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

type Outcome = { ok: true; result: string } | { ok: false; report: ErrorReport };

/**
 * The Lambda Runtime API loop: fetch the next invocation, run the handler on its API Gateway
 * HTTP API event, post the result (or the error), repeat. It only returns by rejecting, always
 * with an `Error`: when the Runtime API cannot be reached or answers with an error, or when
 * `init` throws.
 */
export const runLoop = async (options: LoopOptions): Promise<never> => {
  const fetchRuntime = options.fetch ?? fetch;
  const log = options.log ?? stderrLog;
  const base = `http://${options.api}${RUNTIME_PATH}`;

  const call = async (
    method: 'GET' | 'POST',
    path: string,
    init?: RequestInit,
  ): Promise<Response> => {
    const res = await fetchRuntime(`${base}${path}`, { ...init, method });
    if (!res.ok) {
      throw new Error(`The Lambda Runtime API answered ${res.status} to ${method} ${path}`);
    }
    return res;
  };

  const post = async (path: string, body: string, errorType?: string): Promise<void> => {
    const headers = new Headers({ 'content-type': 'application/json' });
    if (errorType !== undefined) headers.set('lambda-runtime-function-error-type', errorType);
    const res = await call('POST', path, { body, headers });
    await res.arrayBuffer();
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
      const result = await toResult(await options.handler(toRequest(event)));
      return { ok: true, result: JSON.stringify(result) };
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
    const next = await call('GET', '/invocation/next');
    const requestId = next.headers.get('lambda-runtime-aws-request-id');
    if (requestId === null) {
      throw new Error('The Lambda Runtime API sent an invocation without a request id');
    }
    const traceId = next.headers.get('lambda-runtime-trace-id');
    if (traceId === null) delete process.env['_X_AMZN_TRACE_ID'];
    else process.env['_X_AMZN_TRACE_ID'] = traceId;

    const outcome = await invoke(requestId, await next.text());
    const path = `/invocation/${encodeURIComponent(requestId)}`;
    if (outcome.ok) await post(`${path}/response`, outcome.result);
    else await post(`${path}/error`, JSON.stringify(outcome.report), outcome.report.errorType);
  }
};
