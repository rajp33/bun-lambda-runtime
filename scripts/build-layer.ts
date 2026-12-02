#!/usr/bin/env bun
/**
 * Builds the Lambda layer: Bun's Linux release binary at `bin/bun` and this package's `bootstrap`,
 * zipped. The release zip is checked against the SHA-256 in the release's SHASUMS256.txt before it
 * is used.
 *
 *   bun scripts/build-layer.ts [--arch aarch64|x64] [--version 1.4.4] [--out <zip>]
 *
 * Needs `zip` and `unzip` on the PATH.
 */
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const DEFAULT_VERSION = '1.4.4';
const DEFAULT_BASE_URL = 'https://github.com/oven-sh/bun/releases/download';
const BOOTSTRAP = fileURLToPath(new URL('../bootstrap', import.meta.url));

type Arch = 'aarch64' | 'x64';
const isArch = (value: string): value is Arch => value === 'aarch64' || value === 'x64';

const say = (message: string): void => {
  process.stderr.write(`build-layer: ${message}\n`);
};

const run = async (cmd: string[], cwd: string): Promise<void> => {
  const proc = Bun.spawn(cmd, { cwd, stdout: 'ignore', stderr: 'pipe' });
  const [code, stderr] = await Promise.all([proc.exited, new Response(proc.stderr).text()]);
  if (code !== 0) throw new Error(`${cmd.join(' ')} exited with ${code}: ${stderr.trim()}`);
};

const download = async (url: string): Promise<Uint8Array> => {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`GET ${url} answered ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
};

/** The SHA-256 SHASUMS256.txt lists for `name` (lines of `<hex>  <name>`). */
const publishedChecksum = (shasums: string, name: string): string => {
  for (const line of shasums.split('\n')) {
    const [hash, file] = line.trim().split(/\s+/);
    if (hash !== undefined && file?.replace(/^\*/, '') === name) return hash.toLowerCase();
  }
  throw new Error(`SHASUMS256.txt has no checksum for ${name}`);
};

const main = async (): Promise<void> => {
  const { values } = parseArgs({
    options: {
      arch: { type: 'string', default: 'aarch64' },
      version: { type: 'string', default: DEFAULT_VERSION },
      out: { type: 'string' },
      'base-url': { type: 'string', default: DEFAULT_BASE_URL },
    },
  });
  const { arch, version } = values;
  if (!isArch(arch)) throw new Error('--arch must be aarch64 or x64');
  const out = resolve(values.out ?? `bun-lambda-layer-${arch}.zip`);
  const release = `${values['base-url'].replace(/\/$/, '')}/bun-v${version}`;
  const name = `bun-linux-${arch}.zip`;

  say(`downloading ${release}/${name}`);
  const [shasums, zip] = await Promise.all([
    download(`${release}/SHASUMS256.txt`),
    download(`${release}/${name}`),
  ]);
  const expected = publishedChecksum(new TextDecoder().decode(shasums), name);
  const actual = new Bun.CryptoHasher('sha256').update(zip).digest('hex');
  if (actual !== expected) {
    throw new Error(`SHA-256 mismatch for ${name}: expected ${expected}, got ${actual}`);
  }

  const work = await mkdtemp(join(tmpdir(), 'bun-lambda-layer-'));
  try {
    await writeFile(join(work, name), zip);
    await run(['unzip', '-q', name, '-d', 'release'], work);
    const layer = join(work, 'layer');
    await mkdir(join(layer, 'bin'), { recursive: true });
    await copyFile(join(work, 'release', `bun-linux-${arch}`, 'bun'), join(layer, 'bin', 'bun'));
    await copyFile(BOOTSTRAP, join(layer, 'bootstrap'));
    await chmod(join(layer, 'bin', 'bun'), 0o755);
    await chmod(join(layer, 'bootstrap'), 0o755);
    // zip adds to an existing archive, so start from none.
    await rm(out, { force: true });
    await run(['zip', '-q', '-X', out, 'bin/bun', 'bootstrap'], layer);
  } finally {
    await rm(work, { recursive: true, force: true });
  }
  say(`wrote ${out} (Bun ${version}, linux-${arch}, sha256 ${actual})`);
};

main().catch((error: Error) => {
  say(error.message);
  process.exit(1);
});
