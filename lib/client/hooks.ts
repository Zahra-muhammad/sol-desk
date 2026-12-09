'use client';

import { useEffect, useMemo, useState } from 'react';
import { sortProjects } from '@/lib/shared/projects';
import type { Project } from '@/lib/shared/types';
import { useDesk } from './store';

/** Project folders in desk order (stable between renders until one changes). */
export function useProjects(): Project[] {
  const map = useDesk((s) => s.projects);
  return useMemo(() => sortProjects(Object.values(map)), [map]);
}

/** Re-render every `ms` so clocks, greetings, "late" flags and "next" stay current. */
export function useNow(ms = 60000) {
  const [, setT] = useState(0);
  useEffect(() => {
    const t = setInterval(() => setT((x) => x + 1), ms);
    return () => clearInterval(t);
  }, [ms]);
}
