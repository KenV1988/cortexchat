'use client';

import { useCallback, useState, type ReactNode } from 'react';
import { api, type SettingsInfo } from '../../lib/client/api';
import { describeError } from '../../lib/client/errors';
import { useI18n } from '../../lib/i18n/client';
import { Input, useToast } from '../ui';
import { useApi } from '../system/useApi';

/** The stored settings and one way to change them; every change is confirmed or explained by a toast. */
export function useSettings() {
  const { t } = useI18n();
  const toast = useToast();
  const settings = useApi<SettingsInfo>('/api/settings');
  const [saving, setSaving] = useState(false);
  const { setData } = settings;

  const save = useCallback(
    async (patch: Record<string, unknown>): Promise<boolean> => {
      setSaving(true);
      try {
        setData(await api<SettingsInfo>('/api/settings', { method: 'PUT', body: patch }));
        toast({ tone: 'success', message: t('settings.saved'), duration: 2500 });
        return true;
      } catch (error) {
        const friendly = describeError(error, t);
        toast({ tone: 'danger', message: `${friendly.title}. ${friendly.detail ?? friendly.body}` });
        return false;
      } finally {
        setSaving(false);
      }
    },
    [setData, t, toast],
  );

  return { ...settings, save, saving };
}

/** One labelled row in a settings card: text on the left, control on the right (stacked on a phone). */
export function SettingRow({ label, hint, htmlFor, children }: { label: ReactNode; hint?: ReactNode; htmlFor?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between sm:gap-6">
      <div className="min-w-0 sm:max-w-md">
        {htmlFor ? (
          <label htmlFor={htmlFor} className="text-fg text-base font-medium">
            {label}
          </label>
        ) : (
          <p className="text-fg text-base font-medium">{label}</p>
        )}
        {hint && (
          <p id={htmlFor ? `${htmlFor}-hint` : undefined} className="text-fg-muted mt-0.5 text-sm">
            {hint}
          </p>
        )}
      </div>
      <div className="shrink-0">{children}</div>
    </div>
  );
}

/**
 * A whole-number field that saves when the user leaves it or presses Enter.
 * An empty field means "automatic" when `nullable`. An invalid value is
 * explained under the field and not saved.
 */
export function NumberSetting({
  id,
  value,
  min,
  max,
  nullable = false,
  unit,
  placeholder,
  invalidText,
  onSave,
  disabled,
}: {
  id: string;
  value: number | null;
  min: number;
  max: number;
  nullable?: boolean;
  unit?: string;
  placeholder?: string;
  invalidText: string;
  onSave: (value: number | null) => void;
  disabled?: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const shown = draft ?? (value === null ? '' : String(value));

  const commit = () => {
    if (draft === null) return;
    const raw = draft.trim();
    if (raw === '' && nullable) {
      setInvalid(false);
      setDraft(null);
      if (value !== null) onSave(null);
      return;
    }
    const parsed = Number(raw);
    if (raw === '' || !Number.isInteger(parsed) || parsed < min || parsed > max) {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    setDraft(null);
    if (parsed !== value) onSave(parsed);
  };

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={min}
          max={max}
          value={shown}
          placeholder={placeholder}
          disabled={disabled}
          aria-invalid={invalid || undefined}
          aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === 'Enter') commit();
          }}
          className="w-36"
        />
        {unit && <span className="text-fg-muted text-sm">{unit}</span>}
      </div>
      {invalid && (
        <p id={`${id}-error`} role="alert" className="text-danger max-w-xs text-xs sm:text-right">
          {invalidText}
        </p>
      )}
    </div>
  );
}
