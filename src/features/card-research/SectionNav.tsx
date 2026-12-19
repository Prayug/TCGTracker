import type { MouseEvent } from 'react';
import { goToSection } from './researchNav';

export interface SectionLink {
  id: string;
  label: string;
}

export function SectionNav({ links, className }: { links: SectionLink[]; className?: string }) {
  const onClick = (e: MouseEvent<HTMLAnchorElement>, id: string) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
    if (goToSection(id)) e.preventDefault();
  };
  return (
    <nav aria-label="On this page" className={className}>
      <ul className="scrollbar-none flex gap-1 overflow-x-auto">
        {links.map((s) => (
          <li key={s.id} className="shrink-0">
            <a
              href={`#${s.id}`}
              onClick={(e) => onClick(e, s.id)}
              className="inline-flex h-11 items-center whitespace-nowrap px-2.5 text-[13px] text-ink-secondary hover:text-ink-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--focus-ring)] md:h-10"
            >
              {s.label}
            </a>
          </li>
        ))}
      </ul>
    </nav>
  );
}
