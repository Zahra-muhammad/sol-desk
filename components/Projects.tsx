'use client';

import { useProjects } from '@/lib/client/hooks';
import { snd } from '@/lib/client/sound';
import { useDesk } from '@/lib/client/store';
import { inkOn } from '@/lib/shared/projects';
import type { ProjectKey } from '@/lib/shared/types';

/** The coloured project chip on rows, meetings and timer entries. Nothing for no (or a deleted) project. */
export function ProjectChip({ id }: { id: ProjectKey | null }) {
  const p = useDesk((s) => (id ? s.projects[id] : undefined));
  if (!p) return null;
  return (
    <span className="pj" data-project={p.id} style={{ background: p.color, color: inkOn(p.color) }}>
      {p.name}
    </span>
  );
}

/**
 * Pick a project: a row of buttons while there are only a few folders, a dropdown once there are more.
 * `none` labels the "no project" choice ("Any", "No project").
 */
export function ProjectPicker({ value, onChange, none, label = 'Project' }: { value: ProjectKey | ''; onChange: (v: ProjectKey | '') => void; none: string; label?: string }) {
  const projects = useProjects();
  const opts: [ProjectKey | '', string][] = [['', none], ...projects.map((p) => [p.id, p.name] as [string, string])];
  // A value whose folder was deleted shows as the "none" choice.
  const cur = value && projects.some((p) => p.id === value) ? value : '';
  if (projects.length > 3)
    return (
      <select className="in pjsel" aria-label={label} value={cur} onChange={(e) => onChange(e.target.value)}>
        {opts.map(([k, v]) => (
          <option key={k || 'none'} value={k}>
            {v}
          </option>
        ))}
      </select>
    );
  return (
    <div className="seg" role="group" aria-label={label}>
      {opts.map(([k, v]) => (
        <button
          key={k || 'none'}
          type="button"
          className={cur === k ? 'on' : ''}
          aria-pressed={cur === k}
          onClick={() => {
            onChange(k);
            snd('tick');
          }}
        >
          {v}
        </button>
      ))}
    </div>
  );
}
