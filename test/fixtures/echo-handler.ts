import { serve } from '../../src/index';

/**
 * A function that echoes what it received: the Cookie header, the `x-list` header, the raw query
 * and the repeated `tag` parameter in headers, and the request body as an octet stream. It sets
 * two cookies.
 */
serve(async (req) => {
  const url = new URL(req.url);
  const headers = new Headers({
    'content-type': 'application/octet-stream',
    'x-echo-method': req.method,
    'x-echo-cookie': req.headers.get('cookie') ?? '',
    'x-echo-list': req.headers.get('x-list') ?? '',
    'x-echo-query': url.search,
    'x-echo-tags': JSON.stringify(url.searchParams.getAll('tag')),
  });
  headers.append('set-cookie', 'session=s1; Path=/; Secure; HttpOnly');
  headers.append('set-cookie', 'theme=dark; Path=/');
  return new Response(await req.arrayBuffer(), { headers });
});
