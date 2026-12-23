import type { ReplyCheck } from '../../lib/ai';
import type { Translate } from '../../lib/i18n';
import { useT } from '../i18n';

const outcome = (tr: Translate, c: ReplyCheck): { text: string; tone: 'fine' | 'warn' | 'off' } => {
  switch (c.status) {
    case 'ok':
      return { text: tr('ai.checkOk'), tone: 'fine' };
    case 'fixed':
      return { text: tr('ai.checkFixed'), tone: 'fine' };
    case 'kept':
      return { text: tr('ai.checkKept'), tone: 'warn' };
    case 'handed_off':
      return { text: tr('ai.checkHandedOff'), tone: 'warn' };
    default:
      return {
        text: c.reason === 'limit' ? tr('ai.checkSkippedLimit') : tr('ai.checkSkippedFailed'),
        tone: 'off',
      };
  }
};

/** What the check of an answer did, in both "Test" chats (114-check-before-answer criterion 10). */
export function CheckLine({ check }: { check: ReplyCheck }) {
  const tr = useT();
  const { text, tone } = outcome(tr, check);
  return (
    <div className={`tline checked ${tone}`}>
      <strong>{text}</strong>
      {check.problems.length > 0 && (
        <ul>
          {check.problems.map((p, i) => (
            <li key={`${i.toString()}-${p}`}>{p}</li>
          ))}
        </ul>
      )}
      {check.first && (
        <details>
          <summary>
            <span className="closed">{tr('ai.checkFirstAnswer')}</span>
            <span className="opened">{tr('ai.checkHideFirstAnswer')}</span>
          </summary>
          <p>
            <em>{tr('ai.checkNotSent')}</em>
            {check.first}
          </p>
        </details>
      )}
    </div>
  );
}
