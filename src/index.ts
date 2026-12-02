import { runLoop, stderrLog, type Handler, type LoopOptions } from './loop';

export { toRequest, toResult, type ApiGatewayV2Result } from './apigw';
export { isApiGatewayV2Event, parseEvent, type ApiGatewayV2Event } from './event';
export { runLoop, type Handler, type LogEntry, type LoopOptions } from './loop';

export type ServeOptions = Pick<LoopOptions, 'init' | 'log' | 'fetch'>;

/**
 * Runs `handler` as the Lambda function when the process runs in Lambda (that is,
 * `AWS_LAMBDA_RUNTIME_API` is set) and returns `true`. Elsewhere it does nothing and returns
 * `false`. If the loop stops (the Runtime API is gone, or `init` threw), the process logs why and
 * exits with code 1, as Lambda expects of a runtime.
 */
export const serve = (handler: Handler, options: ServeOptions = {}): boolean => {
  const api = process.env['AWS_LAMBDA_RUNTIME_API'];
  if (api === undefined || api === '') return false;
  const log = options.log ?? stderrLog;
  runLoop({ ...options, api, handler, log }).catch((thrown: Error) => {
    log({ level: 'error', message: `The runtime stopped: ${thrown.message}` });
    process.exit(1);
  });
  return true;
};
