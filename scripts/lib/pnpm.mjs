/**
 * Finds a way to run the pnpm version the repository pins, without a global
 * install or administrator rights:
 *   1. pnpm on PATH, if its major version is the pinned one;
 *   2. corepack (bundled with Node.js up to 24; Node.js 25 and newer no longer ship it);
 *   3. npx --yes pnpm@<version> (npm comes with every Node.js; pnpm goes to npm's cache only).
 * capture(cmd, args, opts) runs a command and returns its trimmed output, or undefined on failure.
 * Returns { command: [program, ...prefixArgs], version, via } or undefined.
 */
export function choosePnpm(capture, wanted, env = process.env) {
  const quiet = { env: { ...env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } };
  const direct = capture('pnpm', ['--version']);
  if (direct && direct.startsWith(wanted.split('.')[0] + '.'))
    return { command: ['pnpm'], version: direct, via: 'PATH' };
  const viaCorepack = capture('corepack', [`pnpm@${wanted}`, '--version'], quiet);
  if (viaCorepack)
    return { command: ['corepack', `pnpm@${wanted}`], version: viaCorepack, via: 'corepack' };
  const viaNpx = capture('npx', ['--yes', `pnpm@${wanted}`, '--version'], quiet);
  if (viaNpx) return { command: ['npx', '--yes', `pnpm@${wanted}`], version: viaNpx, via: 'npx' };
  return undefined;
}
