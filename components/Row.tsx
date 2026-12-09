'use client';

import { editItem, toggleDone } from '@/lib/client/actions';
import { MON, TODAY, fmtD, parse } from '@/lib/shared/dates';
import type { Item } from '@/lib/shared/types';
import { ProjectChip } from './Projects';

interface Opts {
  showDate?: boolean;
  noTime?: boolean;
  noProj?: boolean;
}

/** One line in a list: key (to-do) or marker, time, title, project chip, date. Click to edit. */
export function Row({ x, showDate, noTime, noProj }: { x: Item } & Opts) {
  const late = x.type === 'task' && !x.done && !!x.date && x.date < TODAY();
  return (
    <div
      className={`row ${x.done ? 'dn' : ''}`}
      // Hooks for the planner's custom look ("make overdue to-dos red"): type, date, done, late, project.
      data-type={x.type}
      data-date={x.date ?? undefined}
      data-done={x.done || undefined}
      data-late={late || undefined}
      data-project={x.project ?? undefined}
      onClick={(e) => {
        if ((e.target as HTMLElement).closest('.key')) return;
        editItem(x.id);
      }}
    >
      {x.type === 'task' ? (
        <button
          type="button"
          className={`key ${x.done ? 'on' : ''}`}
          aria-label={x.done ? `Mark “${x.title}” not done` : `Mark “${x.title}” done`}
          onClick={(e) => {
            e.stopPropagation();
            toggleDone(x.id);
          }}
        />
      ) : (
        <span className={`mk ${x.type}`} aria-hidden="true" />
      )}
      {!noTime && <span className="tm">{x.time || (x.type === 'task' ? '' : 'all day')}</span>}
      <button type="button" className="ti">
        {x.title}
      </button>
      {!noProj && <ProjectChip id={x.project} />}
      {showDate && x.date && (
        <span className={`due ${late ? 'late' : ''}`}>{x.month ? MON[parse(x.date).getMonth()].slice(0, 3) : fmtD(x.date)}</span>
      )}
    </div>
  );
}
