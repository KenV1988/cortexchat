'use client';

import { ArrowUpRight, Cloud, Cpu } from 'lucide-react';
import { useT } from '../../lib/i18n/client';
import type { MessageKey } from '../../lib/i18n';
import { Popover } from '../ui';

interface Props {
  model: string;
  provider: string;
  category?: string | undefined;
  tier?: string | undefined;
  escalated?: boolean | undefined;
  reasoning?: string[] | undefined;
}

const TIER: Record<string, MessageKey> = {
  tiny_local: 'chat.tier.tiny_local',
  medium_local: 'chat.tier.medium_local',
  open_cloud: 'chat.tier.open_cloud',
  premium: 'chat.tier.premium',
  moe: 'chat.tier.moe',
};
const HOSTED = new Set(['open_cloud', 'premium', 'moe']);

/** Which model wrote a reply, and whether the text left this computer to get it. */
export function RoutingBadge({ model, provider, category, tier, escalated, reasoning }: Props) {
  const t = useT();
  const hosted = tier !== undefined && HOSTED.has(tier);
  return (
    <Popover
      side="top"
      trigger={
        <button
          type="button"
          data-testid="routing-badge"
          title={hosted ? t('chat.cloudHint') : t('chat.whyModel')}
          className={`inline-flex h-6 max-w-full items-center gap-1.5 rounded-sm px-1.5 text-xs ${hosted ? 'bg-cloud-soft text-cloud' : 'text-fg-muted hover:bg-surface-2 hover:text-fg'}`}
        >
          {hosted ? <Cloud size={12} className="shrink-0" aria-hidden /> : <Cpu size={12} className="shrink-0" aria-hidden />}
          <span className="truncate font-mono">{model}</span>
          {hosted && <span className="font-medium">· {t('chat.cloud')}</span>}
          {escalated && <ArrowUpRight size={12} className="shrink-0" aria-label={t('chat.escalated')} />}
        </button>
      }
    >
      <dl className="text-sm">
        <div className="flex justify-between gap-3">
          <dt className="text-fg-muted">{t('chat.provider')}</dt>
          <dd className="font-mono">{provider}</dd>
        </div>
        {tier && (
          <div className="flex justify-between gap-3">
            <dt className="text-fg-muted">{t('chat.tierLabel')}</dt>
            <dd>{TIER[tier] ? t(TIER[tier]!) : tier}</dd>
          </div>
        )}
        {category && (
          <div className="flex justify-between gap-3">
            <dt className="text-fg-muted">{t('chat.category')}</dt>
            <dd>{category.replaceAll('_', ' ')}</dd>
          </div>
        )}
      </dl>
      {hosted && <p className="text-cloud mt-2 text-sm">{t('chat.cloudHint')}</p>}
      {reasoning && reasoning.length > 0 && (
        <>
          <p className="mt-2 text-sm font-medium">{t('chat.whyModel')}</p>
          <ul className="text-fg-muted mt-1 list-disc space-y-0.5 pl-4 text-xs">
            {reasoning.map((line, index) => (
              <li key={index}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </Popover>
  );
}
