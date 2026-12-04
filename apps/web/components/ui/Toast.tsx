'use client';

import { AlertTriangle, CheckCircle2, Info, X } from 'lucide-react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useT } from '../../lib/i18n/client';
import { cn } from './cn';

export interface ToastInput {
  message: ReactNode;
  tone?: 'info' | 'success' | 'danger' | undefined;
  /** One follow-up, typically Undo. The toast stays longer when present. */
  action?: { label: string; onClick: () => void };
  /** Milliseconds; default 5 s, 8 s with an action. */
  duration?: number | undefined;
}
interface ToastItem extends ToastInput {
  id: number;
}

const ToastContext = createContext<(toast: ToastInput) => void>(() => {});

/** `const toast = useToast(); toast({ message, action })`. */
export function useToast(): (toast: ToastInput) => void {
  return useContext(ToastContext);
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const t = useT();
  const [items, setItems] = useState<ToastItem[]>([]);
  const nextId = useRef(1);
  const timers = useRef(new Map<number, ReturnType<typeof setTimeout>>());

  const dismiss = useCallback((id: number) => {
    const timer = timers.current.get(id);
    if (timer) clearTimeout(timer);
    timers.current.delete(id);
    setItems((prev) => prev.filter((item) => item.id !== id));
  }, []);

  const push = useCallback(
    (toast: ToastInput) => {
      const id = nextId.current++;
      // At most three on screen; the oldest gives way.
      setItems((prev) => [...prev.slice(-2), { ...toast, id }]);
      timers.current.set(
        id,
        setTimeout(() => dismiss(id), toast.duration ?? (toast.action ? 8000 : 5000)),
      );
    },
    [dismiss],
  );

  useEffect(() => {
    const map = timers.current;
    return () => {
      for (const timer of map.values()) clearTimeout(timer);
    };
  }, []);

  const value = useMemo(() => push, [push]);
  return (
    <ToastContext.Provider value={value}>
      {children}
      <div role="region" aria-label={t('shell.toast.region')} className="pointer-events-none fixed right-4 bottom-4 z-[70] flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2">
        {items.map((item) => (
          <div
            key={item.id}
            role={item.tone === 'danger' ? 'alert' : 'status'}
            data-testid="toast"
            className="border-line bg-surface shadow-pop animate-pop-in pointer-events-auto flex items-start gap-2.5 rounded-lg border px-3 py-2.5 text-sm"
          >
            {item.tone === 'danger' ? (
              <AlertTriangle size={16} className="text-danger mt-0.5 shrink-0" aria-hidden />
            ) : item.tone === 'success' ? (
              <CheckCircle2 size={16} className="text-success mt-0.5 shrink-0" aria-hidden />
            ) : (
              <Info size={16} className="text-info mt-0.5 shrink-0" aria-hidden />
            )}
            <div className="text-fg min-w-0 flex-1">{item.message}</div>
            {item.action && (
              <button
                type="button"
                data-testid="toast-action"
                className="text-accent-fg shrink-0 font-medium underline underline-offset-2"
                onClick={() => {
                  item.action!.onClick();
                  dismiss(item.id);
                }}
              >
                {item.action.label}
              </button>
            )}
            <button type="button" aria-label={t('shell.toast.dismiss')} className={cn('text-fg-subtle hover:text-fg shrink-0 rounded-sm')} onClick={() => dismiss(item.id)}>
              <X size={14} aria-hidden />
            </button>
          </div>
        ))}
      </div>
    </ToastContext.Provider>
  );
}
