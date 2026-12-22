'use client';
import { useEffect, useState } from 'react';
import { isPicture, type SendAs, sendAsLabels, sendOptions } from '../lib/attachments';
import { fileSize } from '../lib/format';
import type { Attachment } from '../lib/outbox';
import { useT } from './i18n';
import { Icon } from './visual';

/** The files waiting to be sent, in order (59-inbox-media-v2 criteria 12, 15). */
export function AttachmentList<Q>({
  files,
  disabled,
  onSendAs,
  onRemove,
}: {
  files: Attachment<Q>[];
  disabled: boolean;
  onSendAs: (key: string, as: SendAs) => void;
  onRemove: (key: string) => void;
}) {
  const tr = useT();
  return (
    <ul className="attachments" aria-label={tr('chat.filesToSend')}>
      {files.map((a) => {
        const options = sendOptions(a.file.type);
        return (
          <li key={a.key} className="attachment">
            <Preview file={a.file} />
            <span className="what">
              <span className="file-name" title={a.file.name}>
                {a.file.name}
              </span>
              <span className="muted">{fileSize(tr, a.file.size)}</span>
              {a.frozen && (
                <span className="muted">
                  {tr('chat.sentWithoutConfirmationSendAgainOr')}
                  {a.frozen.caption &&
                    tr('chat.captionTaken', { taken: a.frozen.caption.taken.trim() })}
                </span>
              )}
            </span>
            {options.length > 1 && !a.frozen && (
              <select
                aria-label={tr('chat.sendFileAs', { file: a.file.name })}
                value={a.as}
                disabled={disabled}
                onChange={(e) => onSendAs(a.key, e.target.value as SendAs)}
              >
                {options.map((o) => (
                  <option key={o} value={o}>
                    {sendAsLabels(tr)[o]}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="link"
              aria-label={tr('chat.removeFile', { file: a.file.name })}
              disabled={disabled}
              onClick={() => onRemove(a.key)}
            >
              {tr('chat.remove')}
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function Preview({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!isPicture(file.type)) return;
    const u = URL.createObjectURL(file);
    setUrl(u);
    return () => URL.revokeObjectURL(u);
  }, [file]);
  return url ? (
    // biome-ignore lint/performance/noImgElement: a local file, nothing for the optimizer
    <img src={url} alt="" />
  ) : (
    <span className="file-icon" aria-hidden="true">
      <Icon name="attach" />
    </span>
  );
}
