'use client';

import { namesText, peopleAddress, waitingOf } from '../../lib/store-people';
import { useT } from '../i18n';
import { Icon } from '../visual';
import { useStorePeople } from './use-store-people';

/** Over the tabs of Sales, for who may link, while somebody of the store has nobody here (121-store-people 9). */
export function PeopleAlert({ workspaceId }: { workspaceId: string }) {
  const tr = useT();
  const { people } = useStorePeople(workspaceId, true);
  const names = waitingOf(people).map((p) => p.name);
  if (names.length === 0) return null;
  return (
    <section className="ui-card people-alert" aria-labelledby="people-alert">
      <Icon name="alert" />
      <div>
        <h2 id="people-alert">
          {tr(names.length === 1 ? 'storePeople.alertTitle' : 'storePeople.alertTitleMany', {
            names: namesText(tr, names),
          })}
        </h2>
        <p className="muted">{tr('storePeople.alertText')}</p>
      </div>
      <a className="button primary" href={peopleAddress(workspaceId)}>
        {tr('storePeople.link')}
      </a>
    </section>
  );
}
