'use client';

import { useState } from 'react';
import {
  eventWhen,
  type MenuAction,
  type MenuCard,
  type Special,
  safeLink,
  votesText,
} from '../lib/special';
import { useT } from './i18n';

/** Copies a code or a phone and says how it went; the value stays selectable beside it. */
function CopyButton({ value, label }: { value: string; label: string }) {
  const tr = useT();
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  return (
    <button
      type="button"
      className="link"
      aria-live="polite"
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setState('copied');
        } catch {
          setState('failed');
        }
        setTimeout(() => setState('idle'), 2000);
      }}
    >
      {state === 'copied'
        ? tr('common.copied')
        : state === 'failed'
          ? tr('chat.couldntCopy')
          : label}
    </button>
  );
}

function Action({ a }: { a: MenuAction }) {
  const tr = useT();
  if (a.type === 'copy' && a.value) {
    return (
      <li>
        <span>{a.text}</span>
        <code>{a.value}</code>
        <CopyButton value={a.value} label={tr('chat.copyCode')} />
      </li>
    );
  }
  const link = a.type === 'url' ? safeLink(a.value) : null;
  if (link) {
    return (
      <li>
        <a href={link.href} target="_blank" rel="noreferrer">
          {a.text}
        </a>
        <span className="muted">{link.host}</span>
      </li>
    );
  }
  return (
    <li>
      <span>{a.text}</span>
      {a.type !== 'reply' && a.value && <span className="muted">{a.value}</span>}
    </li>
  );
}

function MenuPart({ c }: { c: MenuCard }) {
  return (
    <>
      {c.title && <strong>{c.title}</strong>}
      {c.body && <div>{c.body}</div>}
      {c.footer && <div className="muted">{c.footer}</div>}
      {!!c.actions?.length && (
        <ul>
          {c.actions.map((a, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: options of one immutable message
            <Action key={i} a={a} />
          ))}
        </ul>
      )}
    </>
  );
}

/** What a special message shows in its bubble (62-special-messages criteria 2-7, 15). */
export function SpecialCard({ s }: { s: Special }) {
  const tr = useT();
  switch (s.type) {
    case 'phone_only':
      return <div className="media-state">{tr('chat.thisMessageCanOnlyBeSeen')}</div>;
    case 'choice':
      return <div className="muted">{s.description}</div>;
    case 'contacts':
      return (
        <div className="special">
          <ul>
            {s.contacts.map((c, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: cards of one immutable message
              <li key={i}>
                <strong>{c.name}</strong>
                {c.phones.map((p) => (
                  <span key={p} className="phone">
                    {p} <CopyButton value={p} label={tr('common.copy')} />
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </div>
      );
    case 'poll':
      return (
        <div className="special">
          <span className="muted">
            {tr('chat.pollValue', {
              value: s.multiple ? tr('chat.severalAnswers') : tr('chat.oneAnswer'),
            })}
          </span>
          <strong>{s.question}</strong>
          <ul>
            {s.options.map((o, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: options of one immutable message
              <li key={i} className="option">
                <span>{o}</span>
                {s.votes && <span className="muted">{votesText(s.votes[i] ?? 0)}</span>}
              </li>
            ))}
          </ul>
        </div>
      );
    case 'event': {
      const when = eventWhen(tr, s.startsAt, s.endsAt);
      const link = safeLink(s.link);
      return (
        <div className="special">
          <span className="muted">{s.canceled ? tr('chat.eventCanceled') : tr('chat.event')}</span>
          <strong>{s.name}</strong>
          {when && <div>{when}</div>}
          {s.place && <div>{s.place}</div>}
          {s.description && <div>{s.description}</div>}
          {link && (
            <a href={link.href} target="_blank" rel="noreferrer">
              {link.host}
            </a>
          )}
        </div>
      );
    }
    case 'menu':
      return (
        <div className="special">
          <MenuPart c={s} />
          {!!s.sections?.length && (
            <>
              {s.menuLabel && <span className="muted">{s.menuLabel}</span>}
              {s.sections.map((x, i) => (
                // biome-ignore lint/suspicious/noArrayIndexKey: sections of one immutable message
                <div key={i}>
                  {x.title && <strong>{x.title}</strong>}
                  <ul>
                    {x.rows.map((r, j) => (
                      // biome-ignore lint/suspicious/noArrayIndexKey: rows of one immutable message
                      <li key={j}>
                        <span>{r.title}</span>
                        {r.description && <span className="muted">{r.description}</span>}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </>
          )}
          {s.cards?.map((c, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: cards of one immutable message
            <div key={i} className="card-part">
              <MenuPart c={c} />
            </div>
          ))}
        </div>
      );
    default:
      return null;
  }
}
