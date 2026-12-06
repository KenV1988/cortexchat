import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// The documented place for configuration is `.env` in the repository root
// (README, the Windows installer, .env.example). Next itself only reads
// `.env` from this directory (apps/web), so load the root file here.
// Variables already set in the real environment always win.
const rootEnv = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../.env');
if (existsSync(rootEnv) && typeof process.loadEnvFile === 'function') {
  const before = { ...process.env };
  try {
    process.loadEnvFile(rootEnv);
  } catch (error) {
    console.warn(`[config] could not read ${rootEnv}:`, error instanceof Error ? error.message : error);
  }
  // loadEnvFile does not override, but be explicit about the precedence.
  for (const [key, value] of Object.entries(before)) process.env[key] = value;
}

const isDev = process.env.NODE_ENV !== 'production';

// Content-Security-Policy for a local assistant:
//  - connect-src/img-src 'self' stop model output (or a prompt injection
//    inside retrieved text) from making the browser send data elsewhere, e.g.
//    through a markdown image pointing at an attacker's server.
//  - frame-ancestors 'none' stops other sites from embedding the app.
// 'unsafe-inline' for scripts is required by Next's inline bootstrap; dev
// additionally needs eval and a websocket for hot reload.
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${isDev ? " 'unsafe-eval'" : ''}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  `connect-src 'self'${isDev ? ' ws: wss:' : ''}`,
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

const NODE_LOADED = ['@cortexchat/documents', '@cortexchat/research', '@cortexchat/artifacts', '@cortexchat/remote'];

/** @type {import('next').NextConfig} */
const nextConfig = {
  // A separate build folder per dev server (CORTEXCHAT_NEXT_DIST_DIR=.next-<name>)
  // keeps a development server from overwriting the production build in `.next`.
  distDir: process.env.CORTEXCHAT_NEXT_DIST_DIR || '.next',
  eslint: { ignoreDuringBuilds: true },
  poweredByHeader: false,
  // better-sqlite3 uses a native .node addon. serverExternalPackages alone
  // doesn't reliably keep it out of the webpack bundle when it's required
  // transitively through a pnpm-workspace-symlinked package (@cortexchat/db)
  // rather than apps/web's own package.json — bundling it breaks the
  // `bindings` package's runtime lookup of the compiled binary. Explicitly
  // externalizing it in the webpack config is the well-established fix.
  //
  // The document, research and artifact packages are loaded by Node itself,
  // not bundled: they start worker threads from their own files and use
  // native or WebAssembly modules (sharp, canvas, the OCR engine, pdf.js).
  // Like better-sqlite3 they are workspace-linked, so they are named as
  // webpack externals explicitly; they are ES modules, hence `import`.
  serverExternalPackages: ['better-sqlite3', ...NODE_LOADED],
  webpack: (config, { isServer }) => {
    if (isServer) {
      config.externals = [
        ...(config.externals ?? []),
        'better-sqlite3',
        ({ request }, callback) => (NODE_LOADED.includes(request) ? callback(null, `import ${request}`) : callback()),
      ];
    }
    return config;
  },
  async headers() {
    return [
      {
        source: '/:path*',
        headers: [
          { key: 'Content-Security-Policy', value: csp },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'Referrer-Policy', value: 'no-referrer' },
          { key: 'Cross-Origin-Opener-Policy', value: 'same-origin' },
          { key: 'Cross-Origin-Resource-Policy', value: 'same-origin' },
          { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
        ],
      },
    ];
  },
};

export default nextConfig;
