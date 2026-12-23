import type { ReplyCheck } from '../../lib/ai';
import type { Translate } from '../../lib/i18n';
import { useT } from '../i18n';

const statusText = (tr: Translate, c: ReplyCheck): string => {
  switch (c.status) {
    case 'ok':
      return tr('ai.checkOk');
    case 'fixed':
      return tr('ai.checkFixed');
    case 'kept':
      return tr('ai.checkKept');
    case 'handed_off':
      return tr('ai.checkHandedOff');
    default:
      return c.reason === 'limit' ? tr('ai.checkSkippedLimit') : tr('ai.checkSkippedFailed');
  }
};

/** What the check of an answer did, in both "Test" chats (114-check-before-answer criterion 10). */
export function CheckLine({ check }: { check: ReplyCheck }) {
  const tr = useT();
  return (
    <>
      {statusText(tr, check)}
      {check.problems.length > 0 && (
        <ul>
          {check.problems.map((p, i) => (
            <li key={`${i.toString()}-${p}`}>{p}</li>
          ))}
        </ul>
      )}
      {check.first && (
        <details>
          <summary>{tr('ai.checkFirstAnswer')}</summary>
          <p>{check.first}</p>
        </details>
      )}
    </>
  );
}
