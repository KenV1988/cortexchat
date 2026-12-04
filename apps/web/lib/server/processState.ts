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
