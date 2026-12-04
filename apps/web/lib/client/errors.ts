/**
 * Turns anything thrown by a request into words for a person: what failed,
 * whether data was affected, whether trying again is safe — in the
 * interface language. The server's own text is kept as optional technical
 * detail and is never the headline. No stack trace, HTML or status dump is
 * ever shown.
 */
import type { MessageKey, Translate } from '../i18n';
import { ApiError } from './api';

export type ErrorKind =
  | 'generic'
  | 'network'
  | 'notFound'
  | 'invalid'
  | 'conflict'
  | 'tooLarge'
  | 'signedOut'
  | 'forbidden'
  | 'busy'
  | 'unavailable'
  | 'storage'
  | 'runtimeDown'
  | 'modelMissing'
  | 'resources'
  | 'internetOff'
  | 'searchProvider';

export interface FriendlyError {
  kind: ErrorKind;
  title: string;
  body: string;
  /** True when the failed operation cannot have changed stored data. */
  dataSafe: boolean;
  /** True when repeating the operation cannot do harm. */
  retrySafe: boolean;
  /** Where to go to fix it, when there is such a place. */
  action?: { label: string; href: string };
  /** The server's own (English) message, for the "Technical details" disclosure. */
  detail?: string;
}

const BY_STATUS: Record<number, ErrorKind> = {
  400: 'invalid',
  401: 'signedOut',
  403: 'forbidden',
  404: 'notFound',
  409: 'conflict',
  413: 'tooLarge',
  415: 'invalid',
  422: 'invalid',
  429: 'busy',
  502: 'unavailable',
  503: 'unavailable',
  504: 'unavailable',
  507: 'storage',
};

/** Server codes (`{ error, code }`) that name a more exact situation than the status does. */
const BY_CODE: Record<string, ErrorKind> = {
  runtime_unavailable: 'runtimeDown',
  model_unavailable: 'modelMissing',
  insufficient_resources: 'resources',
  internet_disabled: 'internetOff',
  search_provider_failed: 'searchProvider',
  disk_full: 'storage',
};

/** Kinds where nothing was written, so the standard reassurance is true. */
const READ_ONLY_FAILURE = new Set<ErrorKind>(['network', 'notFound', 'invalid', 'signedOut', 'forbidden', 'busy', 'unavailable', 'runtimeDown', 'modelMissing', 'resources', 'internetOff', 'searchProvider', 'tooLarge', 'conflict']);
const RETRY_SAFE = new Set<ErrorKind>(['network', 'busy', 'unavailable', 'runtimeDown', 'searchProvider', 'resources', 'generic']);

export function errorKind(error: unknown): ErrorKind {
  if (error instanceof ApiError) {
    if (error.code && BY_CODE[error.code]) return BY_CODE[error.code]!;
    return BY_STATUS[error.status] ?? 'generic';
  }
  // fetch() rejects with TypeError when the server cannot be reached at all.
  if (error instanceof TypeError) return 'network';
  return 'generic';
}

export function describeError(error: unknown, t: Translate): FriendlyError {
  const kind = errorKind(error);
  const raw = error instanceof Error ? error.message.trim() : '';
  const detail = raw && !/^\s*</.test(raw) ? raw.slice(0, 500) : undefined;
  const action =
    kind === 'runtimeDown'
      ? { label: t('errors.runtimeDown.action'), href: '/setup' }
      : kind === 'modelMissing'
        ? { label: t('errors.modelMissing.action'), href: '/models' }
        : undefined;
  return {
    kind,
    title: t(`errors.${kind}.title` as MessageKey),
    body: t(`errors.${kind}.body` as MessageKey),
    dataSafe: READ_ONLY_FAILURE.has(kind),
    retrySafe: RETRY_SAFE.has(kind),
    ...(action ? { action } : {}),
    ...(detail ? { detail } : {}),
  };
}
