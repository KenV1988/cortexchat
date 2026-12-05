'use client';

import { LockKeyhole } from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { useI18n } from '../../lib/i18n/client';
import { LanguagePicker } from '../../components/shell/Preferences';
import { Button, Field, Input } from '../../components/ui';

/** Shown only when network access is enabled: the password gate for other devices. */
export default function LoginPage() {
  const { t } = useI18n();
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password }),
      });
      if (res.ok) {
        window.location.assign('/');
        return;
      }
      setError(res.status === 401 ? t('login.wrong') : res.status === 429 ? t('login.tooMany') : t('login.failed'));
    } catch {
      setError(t('login.unreachable'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="bg-canvas flex h-full items-center justify-center overflow-y-auto p-4">
      <form onSubmit={submit} className="border-line bg-surface w-full max-w-sm rounded-xl border p-6 shadow-sm" data-testid="login-form">
        <LockKeyhole size={24} className="text-fg-muted" aria-hidden />
        <h1 className="text-fg mt-3 text-xl font-semibold">{t('login.title')}</h1>
        <p className="text-fg-muted mt-1 text-sm">{t('login.intro')}</p>
        <div className="mt-5">
          <Field label={t('login.password')} hint={t('login.note')} error={error}>
            {(ids) => <Input {...ids} id="password" type="password" autoComplete="current-password" autoFocus value={password} onChange={(event) => setPassword(event.target.value)} />}
          </Field>
        </div>
        <Button type="submit" variant="primary" className="mt-4 w-full" busy={busy} disabled={!password}>
          {busy ? t('login.busy') : t('login.submit')}
        </Button>
        <div className="mt-5 flex justify-center">
          <LanguagePicker size="sm" />
        </div>
      </form>
    </div>
  );
}
