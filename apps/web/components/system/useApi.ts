'use client';

import { useCallback, useEffect, useState } from 'react';
import { api } from '../../lib/client/api';

/** Loads one API resource; `reload(true)` asks the server to re-detect. */
export function useApi<T>(path: string) {
  const [data, setData] = useState<T | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [loading, setLoading] = useState(true);

  const reload = useCallback(
    async (refresh = false) => {
      setLoading(true);
      try {
        setData(await api<T>(refresh ? `${path}?refresh=true` : path));
        setError(undefined);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'request failed');
      } finally {
        setLoading(false);
      }
    },
    [path],
  );

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, error, loading, reload, setData };
}
