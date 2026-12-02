#!/usr/bin/env bun
/**
 * Builds the Lambda layer: Bun's Linux release binary at `bin/bun` and this package's `bootstrap`,
 * zipped.
 *
 *   bun scripts/build-layer.ts [--arch aarch64|x64] [--version 1.4.4] [--sha256 <hex>] [--out <zip>]
 *
 * The release zip must match a SHA-256 the caller trusts: the one pinned here for the default
 * version, or `--sha256` (required for any other version, and for a non-https `--base-url`).
 * The release's SHASUMS256.txt, served from the same place as the zip, is only a cross-check.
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

/** The SHA-256 of each release zip, as Bun published them in the release's SHASUMS256.txt. */
const PINNED_SHA256: Record<string, Record<Arch, string>> = {
  '1.4.4': {
    aarch64: 'baa6bb36f51d6e58561e02bbea825038a9df454f673d6d776e8bbf86f8c7850e',
    x64: 'bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c',
  },
};

/** The SHA-256 the zip must have: `--sha256` if given, else the pinned one for the version. */
export const trustedChecksum = (
  version: string,
  arch: Arch,
  override: string | undefined,
): string => {
  if (override !== undefined) {
    if (!/^[0-9a-f]{64}$/i.test(override)) throw new Error('--sha256 must be 64 hex digits');
    return override.toLowerCase();
  }
  const pinned = PINNED_SHA256[version]?.[arch];
  if (pinned === undefined) {
    throw new Error(
      `no pinned SHA-256 for Bun ${version} (linux-${arch}); pass the zip's checksum with --sha256`,
    );
  }
  return pinned;
};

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
      sha256: { type: 'string' },
      'base-url': { type: 'string', default: DEFAULT_BASE_URL },
    },
  });
  const { arch, version } = values;
  if (!isArch(arch)) throw new Error('--arch must be aarch64 or x64');
  const expected = trustedChecksum(version, arch, values.sha256);
  const baseUrl = values['base-url'];
  if (new URL(baseUrl).protocol !== 'https:' && values.sha256 === undefined) {
    throw new Error(`refusing ${baseUrl}: a base URL that is not https needs --sha256`);
  }
  const out = resolve(values.out ?? `bun-lambda-layer-${arch}.zip`);
  const release = `${baseUrl.replace(/\/$/, '')}/bun-v${version}`;
  const name = `bun-linux-${arch}.zip`;

  say(`downloading ${release}/${name}`);
  const [shasums, zip] = await Promise.all([
    download(`${release}/SHASUMS256.txt`),
    download(`${release}/${name}`),
  ]);
  const published = publishedChecksum(new TextDecoder().decode(shasums), name);
  if (published !== expected) {
    throw new Error(`SHASUMS256.txt lists ${published} for ${name}, not the trusted ${expected}`);
  }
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

if (import.meta.main) {
  main().catch((error: Error) => {
    say(error.message);
    process.exit(1);
  });
}
