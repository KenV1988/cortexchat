'use client';

import { Fragment, useEffect, useState } from 'react';
import { useT } from '../../lib/i18n/client';
import type { MessageKey } from '../../lib/i18n';
import { isMac, SHORTCUTS, shortcutKeys } from '../../lib/client/shortcuts';
import { Dialog, Kbd } from '../ui';

const CHAT: Array<{ label: MessageKey; keys: string[] }> = [
  { label: 'shortcuts.send', keys: ['Enter'] },
  { label: 'shortcuts.newline', keys: ['Shift', 'Enter'] },
  { label: 'shortcuts.stop', keys: ['Esc'] },
  { label: 'shortcuts.findInChat', keys: ['mod', 'Shift', 'F'] },
];

function Row({ label, keys }: { label: string; keys: string[] }) {
  return (
    <div className="flex items-center justify-between gap-4 py-1.5">
      <dt className="text-fg text-base">{label}</dt>
      <dd className="flex shrink-0 items-center gap-1">
        {keys.map((key, index) => (
          <Fragment key={index}>
            {index > 0 && <span className="text-fg-subtle text-xs">+</span>}
            <Kbd>{key}</Kbd>
          </Fragment>
        ))}
      </dd>
    </div>
  );
}

export function ShortcutsDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const t = useT();
  const [mac, setMac] = useState(false);
  useEffect(() => setMac(isMac()), []);
  const mod = mac ? '⌘' : 'Ctrl';
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={t('shortcuts.title')} description={t('shortcuts.intro')} data-testid="shortcuts-dialog">
      <h3 className="text-fg-muted mt-1 mb-1 text-xs font-semibold uppercase">{t('shortcuts.groupGeneral')}</h3>
      <dl className="divide-line divide-y">
        {SHORTCUTS.map((s) => (
          <Row key={s.id} label={t(s.label)} keys={shortcutKeys(s, mac)} />
        ))}
      </dl>
      <h3 className="text-fg-muted mt-4 mb-1 text-xs font-semibold uppercase">{t('shortcuts.groupChat')}</h3>
      <dl className="divide-line mb-2 divide-y">
        {CHAT.map((s) => (
          <Row key={s.label} label={t(s.label)} keys={s.keys.map((k) => (k === 'mod' ? mod : k))} />
        ))}
      </dl>
    </Dialog>
  );
}
