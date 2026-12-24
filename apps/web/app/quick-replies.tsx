'use client';

import { Bone, Bones, boneWidth, Skeleton } from '@superbaileys/ui';
import { useCallback, useEffect, useRef, useState } from 'react';
import { api } from '../lib/client';
import { type QuickReply, quickOptions } from '../lib/quick-replies';
import { useT } from './i18n';

/**
 * The workspace's quick replies for the message box: loaded when the conversation opens, so a fast
 * `/oi` + Enter finds them, and refreshed each time the list opens (57-inbox-replies Shape 1).
 */
export function useQuickReplies(workspaceId: string | undefined) {
  const [list, setList] = useState<QuickReply[] | null>(null);
  const [failed, setFailed] = useState(false);
  const current = useRef(workspaceId);
  current.current = workspaceId;
  const load = useCallback(async () => {
    if (!workspaceId) return;
    setFailed(false);
    try {
      const r = await api<QuickReply[]>(
        `/quick-replies?workspaceId=${encodeURIComponent(workspaceId)}`,
      );
      if (current.current === workspaceId) setList(r);
    } catch {
      if (current.current === workspaceId) setFailed(true);
    }
  }, [workspaceId]);
  useEffect(() => {
    setList(null);
    void load();
  }, [load]);
  return { list, failed: failed && list === null, load };
}

export function QuickReplyList({
  id,
  options,
  index,
  state,
  onPick,
  onRetry,
}: {
  id: string;
  options: QuickReply[];
  index: number;
  state: 'loading' | 'failed' | 'ready';
  onPick: (r: QuickReply) => void;
  onRetry: () => void;
}) {
  const tr = useT();
  const active = useRef<HTMLDivElement | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `index` moves the active option
  useEffect(() => {
    active.current?.scrollIntoView({ block: 'nearest' });
  }, [index]);
  if (state === 'loading') {
    return (
      <Skeleton status label={tr('inbox.loadingQuickReplies')}>
        <div className="mention-list">
          <Bones n={3}>
            {(i) => (
              <div className="quick-bone">
                <strong>
                  <Bone w={60 + i * 14} />
                </strong>{' '}
                <span className="muted quick-text">
                  <Bone w={boneWidth(i)} />
                </span>
              </div>
            )}
          </Bones>
        </div>
      </Skeleton>
    );
  }
  if (state === 'failed') {
    return (
      <p className="quick-state" role="alert">
        {tr('inbox.couldntLoadTheQuickReplies')}{' '}
        <button type="button" className="link" onClick={onRetry}>
          {tr('common.tryAgain')}
        </button>
      </p>
    );
  }
  return (
    <div id={id} className="mention-list" role="listbox" aria-label={tr('inbox.quickReplies')}>
      {options.map((r, i) => (
        <div
          key={r.id}
          id={`${id}-${i}`}
          ref={i === index ? active : undefined}
          role="option"
          tabIndex={-1}
          aria-selected={i === index}
          onMouseDown={(e) => {
            e.preventDefault();
            onPick(r);
          }}
        >
          <strong>/{r.shortcut}</strong> <span className="muted quick-text">{r.text}</span>
        </div>
      ))}
    </div>
  );
}

/** The list opened by its button, with its own search, over whatever is typed (criterion 6). */
export function QuickReplyPicker({
  list,
  state,
  canManage,
  onPick,
  onRetry,
  onClose,
}: {
  list: QuickReply[];
  state: 'loading' | 'failed' | 'ready';
  canManage: boolean;
  onPick: (r: QuickReply) => void;
  onRetry: () => void;
  onClose: () => void;
}) {
  const tr = useT();
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => input.current?.focus(), []);
  const options = quickOptions(list, query);
  return (
    <section className="quick-picker" aria-label={tr('inbox.chooseAQuickReply')}>
      <div className="quick-search">
        <input
          ref={input}
          type="search"
          aria-label={tr('inbox.searchQuickReplies')}
          placeholder={tr('inbox.searchQuickReplies')}
          value={query}
          onChange={(e) => {
            setQuery(e.target.value);
            setIndex(0);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              onClose();
            } else if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && options.length) {
              e.preventDefault();
              const step = e.key === 'ArrowDown' ? 1 : -1;
              setIndex((i) => (i + step + options.length) % options.length);
            } else if (e.key === 'Enter') {
              e.preventDefault();
              const o = options[index] ?? options[0];
              if (o) onPick(o);
            }
          }}
        />
        <button type="button" onClick={onClose}>
          {tr('common.close')}
        </button>
      </div>
      {state === 'ready' && options.length === 0 ? (
        <p className="quick-state" role="status">
          {list.length ? tr('inbox.noRepliesFound') : tr('inbox.noQuickRepliesYet')}{' '}
          {!list.length && canManage && (
            <a href="/settings/service?tab=quick-replies">{tr('inbox.createReplies')}</a>
          )}
        </p>
      ) : (
        <QuickReplyList
          id="quick-picker-list"
          options={options}
          index={index}
          state={state}
          onPick={onPick}
          onRetry={onRetry}
        />
      )}
    </section>
  );
}
