/**
 * State that must exist exactly once per server process.
 *
 * Next.js can evaluate a module more than once in the same process (the
 * instrumentation hook, route handlers compiled at different times in
 * development). A plain module-level variable would then exist several
 * times, and "one model call at a time" or "Private mode is on" would hold
 * in one copy and not in another. Anything of that kind is kept here, on
 * `globalThis`, so every copy of a module sees the same value.
 */
const BAG = Symbol.for('cortexchat.processState');

export function processState<T extends object>(key: string, init: () => T): T {
  const holder = globalThis as unknown as { [BAG]?: Map<string, object> };
  const bag = (holder[BAG] ??= new Map<string, object>());
  let value = bag.get(key) as T | undefined;
  if (!value) {
    value = init();
    bag.set(key, value);
  }
  return value;
}

/** Tests only: forget everything, as a fresh process would. */
export function resetProcessState(): void {
  delete (globalThis as unknown as { [BAG]?: Map<string, object> })[BAG];
}

type Closable = { open?: boolean; close(): void };
const OPENED = Symbol.for('cortexchat.openedDatabases');

/** Every database connection this process opened; kept outside the state that tests reset. */
export function recordOpenedDatabase(client: Closable): void {
  const holder = globalThis as unknown as { [OPENED]?: Set<Closable> };
  (holder[OPENED] ??= new Set()).add(client);
}

/**
 * Tests only, at the end of a test file: close every database connection
 * still open, as a process does when it ends. Windows cannot delete a
 * folder while a file in it is still open.
 */
export function closeProcessDatabase(): void {
  const holder = globalThis as unknown as { [OPENED]?: Set<Closable>; [BAG]?: Map<string, object> };
  for (const client of holder[OPENED] ?? []) if (client.open) client.close();
  holder[OPENED]?.clear();
  const entry = holder[BAG]?.get('db') as { db?: unknown } | undefined;
  if (entry) entry.db = undefined;
}
