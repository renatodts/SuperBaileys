import type { Translate } from './i18n';

// Who the people of the store's panel are here (122-store-people, AD-143): the api's view and its words.

export interface StorePerson {
  id: string;
  name: string;
  email: string | null;
  left: boolean;
  sales: number;
  state: 'waiting' | 'linked' | 'nobody';
  user: { id: string; name: string } | null;
}

export interface StorePeople {
  storeId: string | null;
  people: StorePerson[];
  users: { id: string; name: string; email: string }[];
}

/** What the choice of who does not use this panel is called, beside the ids of the users. */
export const NOBODY = 'nobody';

/** Names an alert has room for. */
const NAMED = 2;

export const waitingOf = (p: StorePeople | null | undefined): StorePerson[] =>
  p?.people.filter((x) => x.state === 'waiting') ?? [];

/** "Bia", "Bia and Caio" or "Bia, Caio and 3 more". */
export function namesText(tr: Translate, names: string[]): string {
  const [a = '', b = ''] = names;
  if (names.length < 2) return a;
  const more = names.length - NAMED;
  return more > 0
    ? tr('storePeople.namesAndMore', { a, b, n: more })
    : tr('storePeople.namesTwo', { a, b });
}

/** The line of the part in the list of the store: who waits, else who is linked. */
export function peopleLine(tr: Translate, p: StorePeople): { text: string; alert: boolean } {
  const waiting = waitingOf(p).length;
  if (waiting > 0) {
    const text =
      waiting === 1 ? tr('storePeople.waitingOne') : tr('storePeople.waitingMany', { n: waiting });
    return { text, alert: true };
  }
  const n = p.people.filter((x) => x.state === 'linked').length;
  if (n === 0) return { text: tr('storePeople.noneLinked'), alert: false };
  return {
    text: n === 1 ? tr('storePeople.linkedOne') : tr('storePeople.linkedMany', { n }),
    alert: false,
  };
}

export const salesMadeText = (tr: Translate, n: number): string =>
  n === 0
    ? tr('storePeople.salesNone')
    : n === 1
      ? tr('storePeople.salesOne')
      : tr('storePeople.salesMany', { n });

/** What a choice did, for its toast. */
export function choiceText(
  tr: Translate,
  person: string,
  user: string | null,
  sales: number,
): string {
  const who = user
    ? tr('storePeople.linkedTo', { person, user })
    : tr('storePeople.setNobody', { person });
  if (sales === 0) return who;
  const moved =
    sales === 1 ? tr('storePeople.movedOne') : tr('storePeople.movedMany', { n: sales });
  return `${who} ${moved}`;
}

/** Who waits first; while the part is open nobody changes place under the cursor. */
export function inPlace(people: StorePerson[], order: string[]): StorePerson[] {
  const at = new Map(order.map((id, i) => [id, i]));
  return [...people].sort((a, b) => (at.get(a.id) ?? -1) - (at.get(b.id) ?? -1));
}

export const peopleAddress = (workspaceId: string): string =>
  `/settings/sales?${new URLSearchParams({ tab: 'store', workspace: workspaceId, part: 'people' })}`;
