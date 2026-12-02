# bun-lambda-runtime

A small, dependency-free AWS Lambda custom runtime for [Bun](https://bun.sh), for functions behind
an **API Gateway HTTP API** (payload format 2.0). You write a `fetch`-style handler,
`(req: Request) => Promise<Response>`; the runtime turns each API Gateway event into a `Request`
and your `Response` into the result API Gateway expects.

It also builds the Lambda layer: Bun's official Linux binary, checked against Bun's published
SHA-256, plus a `bootstrap` script.

## Why

Bun ships a Lambda runtime in its repository,
[`packages/bun-lambda/runtime.ts`](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts).
As of `bun-v1.4.4`, its API Gateway HTTP API translation loses or corrupts parts of the request:

| Upstream behaviour (bun-v1.4.4)                                                                                                                                                                                                           | Effect                                                                                                                 | This runtime                                       |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------- |
| [Passes `event.cookies` as `Set-Cookie` request headers](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts#L368-L370)                                                                                         | The app sees no `Cookie` header, so cookie authentication breaks                                                       | Joins `cookies` into one `Cookie` header with `; ` |
| [Splits every header value on `,`](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts#L363-L367)                                                                                                               | Values such as `Accept`, dates and `X-Forwarded-For` are taken apart and re-joined                                     | Keeps every header value as API Gateway sent it    |
| [Ignores `rawQueryString` and rebuilds the query from `queryStringParameters`](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts#L373-L377)                                                                   | API Gateway joins repeated keys with commas there, so `?tag=a&tag=b` becomes `?tag=a%2Cb`; order and encoding are lost | Uses `rawPath` and `rawQueryString` unchanged      |
| [Decodes base64 bodies to UTF-8 text](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts#L286-L294)                                                                                                            | Binary uploads (images, archives) are corrupted                                                                        | Decodes base64 bodies to bytes                     |
| [Imports `aws4fetch`](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/runtime.ts#L1), which [the bootstrap](https://github.com/oven-sh/bun/blob/bun-v1.4.4/packages/bun-lambda/bootstrap) leaves to Bun's auto-install | An unpinned package is installed from npm at every cold start                                                          | No dependencies; Bun runs with `--no-install`      |

## Usage

The package is not on npm. Add it as a git dependency, pinned to a commit:

```sh
bun add git+https://github.com/<owner>/bun-lambda-runtime.git#<commit>
```

Write the function's entry file and call `serve` with your handler:

```ts
// src/index.ts
import { serve } from 'bun-lambda-runtime';

serve(async (req) => {
  const url = new URL(req.url);
  return Response.json({ path: url.pathname, cookie: req.headers.get('cookie') });
});
```

`serve` starts the runtime loop when `AWS_LAMBDA_RUNTIME_API` is set (that is, in Lambda) and
returns `true`. Anywhere else it does nothing and returns `false`, so the same file can also be
imported by tests or a local server.

Bundle it to a single JavaScript file and deploy that file as the function's code:

```sh
bun build src/index.ts --target bun --outfile dist/index.js
```

### Handler convention

The `bootstrap` runs

```sh
exec /opt/bin/bun --no-install "${LAMBDA_TASK_ROOT}/${_HANDLER%%.*}.js"
```

so the function's **handler setting names the file**, and everything from the first `.` on is
ignored: `index.handler` runs `index.js` at the root of the function's code. That file must call
`serve`. Set the function's runtime to `provided.al2023` and its architecture to match the layer.

`--no-install` turns off Bun's auto-install: the bundle must carry its dependencies.

### Initialisation

Work that must finish before the first request (reading configuration, opening a pool) can go in
`init`. If it throws, the failure is reported to Lambda's `/runtime/init/error`:

```ts
serve(handler, {
  init: async () => {
    config = await loadConfig();
  },
});
```

### Errors

If the handler throws (or the event is not an API Gateway HTTP API event), the invocation is
reported to the Runtime API's `/error` endpoint with `{ errorType, errorMessage }`, where
`errorType` is the error's `name`. API Gateway then answers the client with a 500.

The report never includes a stack, and its `errorMessage` is `"Internal error"` unless the error
opts in with an `expose: true` property:

```ts
throw Object.assign(new Error('page must be positive'), { expose: true });
```

The full error, stack included, goes to the function's log (stderr, so CloudWatch) as one JSON
line. Most applications should catch their own errors and return a `Response`; this is the last
resort.

### Translation

`toRequest(event)`:

- The URL is `https://` (or `x-forwarded-proto`), the `host` header (or
  `requestContext.domainName`), then `rawPath` and `rawQueryString` as sent.
- Header values are kept as sent. `x-forwarded-for` is the value API Gateway set.
- `cookies` become one `Cookie` header, joined with `; `.
- A base64 body becomes bytes; a text body is passed as is. GET and HEAD requests carry no body.

`toResult(response)`:

- Every `Set-Cookie` goes in `cookies[]`. Every other header becomes one string (repeated headers
  joined with `, `).
- The body is text for `text/*`, `application/json`, `application/*+json`, `application/xml` and
  `application/javascript`, and base64 (`isBase64Encoded: true`) for anything else, including a
  body without a `Content-Type`.

`toRequest`, `toResult`, `runLoop` and the `isApiGatewayV2Event` type guard are exported for
custom setups.

## Building the layer

```sh
bun scripts/build-layer.ts                  # bun-lambda-layer-aarch64.zip, Bun 1.4.4
bun scripts/build-layer.ts --arch x64       # bun-lambda-layer-x64.zip
bun scripts/build-layer.ts --version 1.4.4 --out dist/layer.zip
```

(Installed as a dependency, the same script is the `bun-lambda-build-layer` command.)

The script downloads `bun-linux-<arch>.zip` and `SHASUMS256.txt` from
`https://github.com/oven-sh/bun/releases/download/bun-v<version>/`, aborts unless the zip's SHA-256
matches the published one, and writes a zip holding exactly `bin/bun` and `bootstrap`, both
executable. Lambda unpacks layers into `/opt`. It needs `zip` and `unzip` on the `PATH`.

Publish it with, for example,
`aws lambda publish-layer-version --layer-name bun --zip-file fileb://bun-lambda-layer-aarch64.zip --compatible-architectures arm64 --compatible-runtimes provided.al2023`.

## Limits

- Only API Gateway HTTP API events, payload format 2.0. REST APIs (payload 1.0), ALB, SQS,
  WebSocket and other event sources are reported as errors. Lambda function URLs send the same
  payload format and should work, but are not tested.
- No response streaming: the whole body is buffered, and Lambda's response size limit applies.
- Repeated request headers arrive joined with commas, because that is how API Gateway sends them.
- With a named stage (not `$default`), `rawPath` includes the stage prefix, as API Gateway sends
  it.
- The function's deadline (`Lambda-Runtime-Deadline-Ms`) and context are not passed to the
  handler.
- Built and tested on Linux. The layer script needs `zip` and `unzip`.

## Development

```sh
bun install
bun run format:check && bun run lint && bun run typecheck && bun test
```

The tests do not use the network. The loop and end-to-end tests run against a local fake of the
Lambda Runtime API; the end-to-end test runs a real `bun` process on
`test/fixtures/echo-handler.ts`. The layer test builds from a local fixture release.

CI also runs the built layer and a bundled handler under the AWS Lambda Runtime Interface Emulator
in the `provided.al2023` image (`test/rie/`), which needs Docker.

## Licence

MIT
