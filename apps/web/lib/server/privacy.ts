import { processState } from './processState';

/*
 * Whether hosted models are off limits. Kept in its own module, importing
 * nothing but the process-state holder, so it works whichever of
 * providers.ts and runtime.ts happens to be loaded first.
 */

/** `CORTEXCHAT_LOCAL_ONLY`: the hard switch. It cannot be turned off from the app. */
export function isLocalOnlyByEnv(): boolean {
  return /^(1|true|yes|on)$/i.test((process.env.CORTEXCHAT_LOCAL_ONLY ?? '').trim());
}

const privacy = processState<{ source: (() => boolean) | undefined }>('privacy', () => ({ source: undefined }));

/**
 * Tells this module how to find out whether Private Offline mode is
 * selected (runtime.ts reads it from the stored settings). Asked on every
 * check, so there is no moment — after a restart, or in a part of the
 * server that has not looked at the settings yet — where the answer is a
 * stale "off".
 */
export function registerPrivateModeSource(source: () => boolean): void {
  privacy.source = source;
}

/**
 * Local-only: nothing is ever sent to a hosted model, whatever keys are
 * configured. On when the environment says so or when the user selected
 * Private Offline mode. If the stored mode cannot be read, hosted models
 * stay off: failing closed is the safe direction.
 */
export function isLocalOnly(): boolean {
  if (isLocalOnlyByEnv()) return true;
  if (!privacy.source) return false;
  try {
    return privacy.source();
  } catch {
    return true;
  }
}
