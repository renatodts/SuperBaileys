'use client';

import { useEffect, useId, useRef, useState } from 'react';
import type { StepType } from '../../../lib/bots';
import {
  BLOCK_KINDS,
  type BlockKind,
  kindOf,
  type Point,
  searchPalette,
} from '../../../lib/canvas';
import type { Translate } from '../../../lib/i18n';
import { useT } from '../../i18n';
import { Icon } from '../../visual';
import { StepIcon } from './blocks';

// The list of blocks to add (98-flow-editor-full-page criterion 11): beside the canvas, in a dialog
// on a phone, and where an arrow was dropped.

export const DRAG_TYPE = 'application/x-superbaileys-step';

const kindLabels = (tr: Translate): Record<BlockKind, string> => ({
  talk: tr('flow.kindTalk'),
  decide: tr('flow.kindDecide'),
  act: tr('flow.kindAct'),
  end: tr('flow.kindEnd'),
});

export function BlockList({
  onPick,
  only,
  draggable = false,
  focus = false,
}: {
  onPick: (type: StepType) => void;
  /** Which kinds are offered; all when absent. */
  only?: ((type: StepType) => boolean) | undefined;
  draggable?: boolean;
  /** The search takes the focus when the list opens. */
  focus?: boolean;
}) {
  const tr = useT();
  const id = useId();
  const [text, setText] = useState('');
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (focus) search.current?.focus();
  }, [focus]);
  const found = searchPalette(tr, text).filter((t) => !only || only(t.type));
  return (
    <div className="cv-list">
      <label className="cv-search">
        <Icon name="search" size={16} />
        <span className="sr">{tr('flow.searchBlocks')}</span>
        <input
          ref={search}
          type="search"
          value={text}
          placeholder={tr('flow.searchBlocks')}
          autoComplete="off"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            const first = found[0];
            if (e.key === 'Enter' && text.trim() && first) {
              e.preventDefault();
              setText('');
              onPick(first.type);
            }
          }}
        />
      </label>
      <nav className="cv-groups" aria-label={tr('flow.blocks')}>
        {BLOCK_KINDS.map((kind) => {
          const tiles = found.filter((t) => kindOf(t.type) === kind);
          if (tiles.length === 0) return null;
          return (
            <section key={kind} aria-labelledby={`${id}-${kind}`}>
              <h3 id={`${id}-${kind}`}>{kindLabels(tr)[kind]}</h3>
              <ul className="cv-tiles">
                {tiles.map((t) => (
                  <li key={t.type}>
                    <button
                      type="button"
                      className="cv-tile"
                      draggable={draggable}
                      onDragStart={(e) => {
                        e.dataTransfer.setData(DRAG_TYPE, t.type);
                        e.dataTransfer.effectAllowed = 'copy';
                      }}
                      onClick={() => onPick(t.type)}
                    >
                      <StepIcon type={t.type} />
                      {t.label}
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
        {found.length === 0 && <p className="muted">{tr('flow.noBlockFound')}</p>}
      </nav>
    </div>
  );
}

/** The same list opened at a point of the canvas; Esc or a click outside cancels. */
export function BlockPicker({
  at,
  only,
  onPick,
  onClose,
}: {
  at: Point;
  only?: ((type: StepType) => boolean) | undefined;
  onPick: (type: StepType) => void;
  onClose: () => void;
}) {
  const tr = useT();
  const box = useRef<HTMLDivElement>(null);
  const latest = useRef(onClose);
  latest.current = onClose;
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    if (!el.matches(':popover-open')) el.showPopover();
    const place = (from: number, size: number, room: number) =>
      `${Math.round(Math.max(8, Math.min(from, room - size - 8)))}px`;
    el.style.left = place(at.x, el.offsetWidth, window.innerWidth);
    el.style.top = place(at.y, el.offsetHeight, window.innerHeight);
    const onToggle = (e: Event) => {
      if ((e as ToggleEvent).newState === 'closed') latest.current();
    };
    el.addEventListener('toggle', onToggle);
    return () => el.removeEventListener('toggle', onToggle);
  }, [at.x, at.y]);
  return (
    <div
      ref={box}
      popover="auto"
      role="dialog"
      aria-label={tr('flow.addBlock')}
      className="cv-picker"
    >
      <BlockList only={only} focus onPick={onPick} />
    </div>
  );
}
