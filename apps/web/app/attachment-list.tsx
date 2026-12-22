'use client';
import { useEffect, useState } from 'react';
import { isPicture, SEND_AS_LABEL, type SendAs, sendOptions } from '../lib/attachments';
import { fileSize } from '../lib/format';
import type { Attachment } from '../lib/outbox';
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
  return (
    <ul className="attachments" aria-label="Arquivos para enviar">
      {files.map((a) => {
        const options = sendOptions(a.file.type);
        return (
          <li key={a.key} className="attachment">
            <Preview file={a.file} />
            <span className="what">
              <span className="file-name" title={a.file.name}>
                {a.file.name}
              </span>
              <span className="muted">{fileSize(a.file.size)}</span>
              {a.frozen && (
                <span className="muted">
                  Envio sem confirmação. Envie de novo ou remova.
                  {a.frozen.caption && ` Legenda: ${a.frozen.caption.taken.trim()}`}
                </span>
              )}
            </span>
            {options.length > 1 && !a.frozen && (
              <select
                aria-label={`Enviar ${a.file.name} como`}
                value={a.as}
                disabled={disabled}
                onChange={(e) => onSendAs(a.key, e.target.value as SendAs)}
              >
                {options.map((o) => (
                  <option key={o} value={o}>
                    {SEND_AS_LABEL[o]}
                  </option>
                ))}
              </select>
            )}
            <button
              type="button"
              className="link"
              aria-label={`Remover ${a.file.name}`}
              disabled={disabled}
              onClick={() => onRemove(a.key)}
            >
              remover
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
