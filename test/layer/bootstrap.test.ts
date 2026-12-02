import { afterAll, beforeAll, expect, it } from 'bun:test';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs `bootstrap` with /opt/bin/bun swapped for a script that prints its arguments, since the
 * real path only exists in Lambda.
 */

let dir: string;
let bootstrap: string;

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'bootstrap-'));
  const fakeBun = join(dir, 'bun');
  await writeFile(fakeBun, '#!/bin/sh\nprintf "%s\\n" "$@"\n');
  await chmod(fakeBun, 0o755);
  const source = await readFile(join(import.meta.dir, '../../bootstrap'), 'utf8');
  expect(source).toContain('exec /opt/bin/bun ');
  bootstrap = join(dir, 'bootstrap');
  await writeFile(bootstrap, source.replace('exec /opt/bin/bun ', `exec ${fakeBun} `));
  await chmod(bootstrap, 0o755);
});

afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const runBootstrap = async (env: Record<string, string>) => {
  const proc = Bun.spawn([bootstrap], { env, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout] = await Promise.all([proc.exited, new Response(proc.stdout).text()]);
  return { code, args: stdout.trim().split('\n') };
};

it('runs the handler file named before the first dot, without auto-install', async () => {
  expect(await runBootstrap({ LAMBDA_TASK_ROOT: '/var/task', _HANDLER: 'index.handler' })).toEqual({
    code: 0,
    args: ['--no-install', '/var/task/index.js'],
  });
  expect(await runBootstrap({ LAMBDA_TASK_ROOT: '/var/task', _HANDLER: 'app.a.b' })).toEqual({
    code: 0,
    args: ['--no-install', '/var/task/app.js'],
  });
});

it('fails without _HANDLER', async () => {
  const { code } = await runBootstrap({ LAMBDA_TASK_ROOT: '/var/task' });
  expect(code).not.toBe(0);
});
