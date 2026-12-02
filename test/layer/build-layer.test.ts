import { afterAll, beforeAll, describe, expect, it } from 'bun:test';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/**
 * Runs scripts/build-layer.ts against a local fake of Bun's release downloads: a fixture zip
 * laid out like Bun's (`bun-linux-<arch>/bun`) and a SHASUMS256.txt. No network.
 */

const SCRIPT = join(import.meta.dir, '../../scripts/build-layer.ts');
const FAKE_BUN = '#!/bin/sh\necho fake bun\n';

let dir: string;
let server: ReturnType<typeof Bun.serve>;
let files: Map<string, Uint8Array>;

const run = async (cmd: string[], cwd: string) => {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'pipe', stderr: 'pipe' });
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ]);
  return { code, stdout, stderr };
};

const sha256 = (bytes: Uint8Array): string =>
  new Bun.CryptoHasher('sha256').update(bytes).digest('hex');

/** A release zip laid out like Bun's: `bun-linux-<arch>/bun`. */
const releaseZip = async (arch: string): Promise<Uint8Array> => {
  const work = await mkdtemp(join(dir, 'release-'));
  await mkdir(join(work, `bun-linux-${arch}`));
  await writeFile(join(work, `bun-linux-${arch}`, 'bun'), FAKE_BUN);
  await chmod(join(work, `bun-linux-${arch}`, 'bun'), 0o755);
  const result = await run(['zip', '-q', '-r', 'release.zip', `bun-linux-${arch}`], work);
  if (result.code !== 0) throw new Error(result.stderr);
  return new Uint8Array(await readFile(join(work, 'release.zip')));
};

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'build-layer-'));
  const aarch64 = await releaseZip('aarch64');
  const x64 = await releaseZip('x64');
  const tampered = new Uint8Array(x64);
  files = new Map([
    ['/bun-v1.4.4/bun-linux-aarch64.zip', aarch64],
    ['/bun-v1.4.4/bun-linux-x64.zip', x64],
    [
      '/bun-v1.4.4/SHASUMS256.txt',
      new TextEncoder().encode(
        `${sha256(aarch64)}  bun-linux-aarch64.zip\n${sha256(x64)}  bun-linux-x64.zip\n`,
      ),
    ],
    // 9.9.9 publishes a checksum that does not match its zip.
    ['/bun-v9.9.9/bun-linux-aarch64.zip', tampered],
    [
      '/bun-v9.9.9/SHASUMS256.txt',
      new TextEncoder().encode(`${'0'.repeat(64)}  bun-linux-aarch64.zip\n`),
    ],
    // 8.8.8 publishes no checksum for the zip.
    ['/bun-v8.8.8/bun-linux-aarch64.zip', aarch64],
    ['/bun-v8.8.8/SHASUMS256.txt', new TextEncoder().encode(`${sha256(x64)}  bun-linux-x64.zip\n`)],
  ]);
  server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    fetch: (req) => {
      const body = files.get(new URL(req.url).pathname);
      return body === undefined ? new Response('not found', { status: 404 }) : new Response(body);
    },
  });
});

afterAll(async () => {
  await server.stop(true);
  await rm(dir, { recursive: true, force: true });
});

const buildLayer = (args: string[], cwd: string) =>
  run([process.execPath, SCRIPT, '--base-url', `http://127.0.0.1:${server.port}`, ...args], cwd);

const listZip = async (zip: string): Promise<string[]> => {
  const result = await run(['unzip', '-Z1', zip], dir);
  return result.stdout.trim().split('\n').toSorted();
};

describe('build-layer', () => {
  it('packs exactly bin/bun and bootstrap for aarch64 by default', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const result = await buildLayer([], cwd);
    expect(result.stderr).toContain('bun-lambda-layer-aarch64.zip');
    expect(result.code).toBe(0);
    const zip = join(cwd, 'bun-lambda-layer-aarch64.zip');
    expect(await listZip(zip)).toEqual(['bin/bun', 'bootstrap']);

    const extracted = join(cwd, 'extracted');
    await run(['unzip', '-q', zip, '-d', extracted], cwd);
    expect(await readFile(join(extracted, 'bin/bun'), 'utf8')).toBe(FAKE_BUN);
    expect(await readFile(join(extracted, 'bootstrap'), 'utf8')).toBe(
      await readFile(join(import.meta.dir, '../../bootstrap'), 'utf8'),
    );
    expect((await stat(join(extracted, 'bin/bun'))).mode & 0o777).toBe(0o755);
    expect((await stat(join(extracted, 'bootstrap'))).mode & 0o777).toBe(0o755);
  });

  it('packs x64 with --arch x64 and writes to --out', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const out = join(cwd, 'layer.zip');
    // A stale file at --out is replaced, not added to.
    await writeFile(out, 'stale');
    const result = await buildLayer(['--arch', 'x64', '--out', out], cwd);
    expect(result.code).toBe(0);
    expect(await listZip(out)).toEqual(['bin/bun', 'bootstrap']);
  });

  it('aborts on a checksum mismatch and writes nothing', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const result = await buildLayer(['--version', '9.9.9'], cwd);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('SHA-256 mismatch for bun-linux-aarch64.zip');
    expect(await Bun.file(join(cwd, 'bun-lambda-layer-aarch64.zip')).exists()).toBe(false);
  });

  it('aborts when SHASUMS256.txt has no entry for the zip', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const result = await buildLayer(['--version', '8.8.8'], cwd);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('no checksum for bun-linux-aarch64.zip');
  });

  it('aborts when a download fails', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const result = await buildLayer(['--version', '7.7.7'], cwd);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('404');
  });

  it('rejects an unknown architecture', async () => {
    const cwd = await mkdtemp(join(dir, 'out-'));
    const result = await buildLayer(['--arch', 'arm'], cwd);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('--arch must be aarch64 or x64');
  });
});
