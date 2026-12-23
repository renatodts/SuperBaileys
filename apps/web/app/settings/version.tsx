'use client';

import { type ReactNode, useEffect, useState } from 'react';
import { api } from '../../lib/client';
import { type LinePart, lineParts, type VersionInfo } from '../../lib/version';
import { useT } from '../i18n';
import { Icon } from '../visual';

// New versions of the platform (107-version-notice), for the super-admin.

/** What the page read, or what the browser reads after it is drawn; a failure is only no answer. */
export function useVersion(read: VersionInfo | null, asks: boolean): VersionInfo | null {
  const [late, setLate] = useState<VersionInfo | null>(null);
  const missing = asks && !read;
  useEffect(() => {
    if (!missing) return;
    let gone = false;
    api<VersionInfo>('/admin/version')
      .then((v) => {
        if (!gone) setLate(v);
      })
      .catch(() => undefined);
    return () => {
      gone = true;
    };
  }, [missing]);
  return read ?? (asks ? late : null);
}

function Out({
  href,
  className,
  children,
}: {
  href: string;
  className?: string;
  children: string;
}) {
  return (
    <a href={href} className={className} target="_blank" rel="noopener noreferrer">
      {children}
    </a>
  );
}

/** Over the tabs of Platform while there is a newer version (criteria 8, 9). */
export function UpdateNotice({ version }: { version: VersionInfo }) {
  const tr = useT();
  if (!version.latest) return null;
  return (
    <section className="ui-card version-notice" aria-labelledby="version-notice">
      <Icon name="spark" />
      <div>
        <h2 id="version-notice">{tr('version.available', { version: version.latest.tag })}</h2>
        {version.current && (
          <p className="muted">{tr('version.youHave', { version: version.current })}</p>
        )}
        {version.breaking.length > 0 && (
          <p className="version-breaking">
            {tr('version.readBefore')}{' '}
            {version.breaking.map((v) => (
              <span key={v.tag}>
                <Out href={v.url}>{v.tag}</Out>
              </span>
            ))}
          </p>
        )}
      </div>
      <div className="version-links">
        <Out href={version.latest.url} className="button">
          {tr('version.seeWhatChanged')}
        </Out>
        <Out href={version.guideUrl} className="button primary">
          {tr('version.howToUpdate')}
        </Out>
      </div>
    </section>
  );
}

/** The quiet line at the end of Platform (criteria 10 to 12). */
export function VersionLine({ version: v }: { version: VersionInfo }) {
  const tr = useT();
  const parts = lineParts(v);
  if (parts.length === 0) return null;
  const text: Record<LinePart, ReactNode> = {
    installed: tr('admin.version', { version: v.current ?? '' }),
    upToDate: tr('version.upToDate'),
    notes: v.latest && <Out href={v.latest.url}>{tr('version.seeWhatChanged')}</Out>,
    latest: v.latest && (
      <>
        {tr('version.latest')} <Out href={v.latest.url}>{v.latest.tag}</Out>
      </>
    ),
    failed: tr('version.couldntCheck'),
  };
  return (
    <p className="muted version-line">
      {parts.map((p) => (
        <span key={p}>{text[p]}</span>
      ))}
    </p>
  );
}
