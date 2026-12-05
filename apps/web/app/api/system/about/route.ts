import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { APP_VERSION } from '../../../../lib/server/db';
import { route } from '../../../../lib/server/http';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

interface Component {
  name: string;
  version: string;
  license: string | null;
}

/**
 * The components the web application depends on directly, with the licence
 * each one states in its own package.json — read from the installed
 * packages, not from a list kept by hand. No paths are returned.
 */
function components(): Component[] {
  const root = process.cwd();
  let wanted: string[] = [];
  try {
    const own = JSON.parse(readFileSync(path.join(root, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    wanted = Object.keys(own.dependencies ?? {}).filter((name) => !name.startsWith('@cortexchat/'));
  } catch {
    return [];
  }
  const require = createRequire(path.join(root, 'package.json'));
  const found: Component[] = [];
  for (const name of wanted.sort()) {
    try {
      // Walk up from the package's entry file to its own package.json.
      let dir = path.dirname(require.resolve(name));
      for (let depth = 0; depth < 6; depth += 1) {
        try {
          const meta = JSON.parse(readFileSync(path.join(dir, 'package.json'), 'utf8')) as { name?: string; version?: string; license?: unknown };
          if (meta.name === name) {
            found.push({ name, version: meta.version ?? '', license: typeof meta.license === 'string' ? meta.license : null });
            break;
          }
        } catch {
          /* keep walking up */
        }
        dir = path.dirname(dir);
      }
    } catch {
      /* not resolvable in this build: left out rather than guessed */
    }
  }
  return found;
}

export const GET = route('api/system/about', async (): Promise<Response> => {
  return Response.json({ version: APP_VERSION, node: process.versions.node, license: 'MIT', components: components() });
});
