// What is typed in a new deal, its save and what it made, by conversation (87-chat-sales-panel, AD-108).
// Held by the inbox, above the open conversation, as the files to send are (lib/outbox.ts): a form left
// while it saves loses neither what was typed nor the answer. No React and no fetch here.
import { anyPicked, NO_TYPED_TERMS } from './new-deal';
import type { StoreOrder } from './orders';
import type { TypedTerms } from './sale';

/** The form as filled in. The contact is not here: a conversation's may change under the draft. */
export interface DealTyped {
  picked: Record<string, number>;
  terms: TypedTerms;
  termsOpen: boolean;
  value: string;
  valueOpen: boolean;
  fields: Record<string, string>;
  /** Null: the contact's name, until the person types one (84-new-deal-form criterion 13). */
  title: string | null;
  /** Null: where the form starts. */
  place: { pipelineId?: string; stageId?: string } | null;
  /** Null: the person at the panel; '' is nobody. */
  ownerId: string | null;
  closeOn: string;
}

export const NOTHING_TYPED: DealTyped = {
  picked: {},
  terms: NO_TYPED_TERMS,
  termsOpen: false,
  value: '',
  valueOpen: false,
  fields: {},
  title: null,
  place: null,
  ownerId: null,
  closeOn: '',
};

/** Whether closing the form would lose something. */
export const hasTyped = (t: DealTyped): boolean =>
  anyPicked(t.picked) ||
  [t.value, t.closeOn, t.terms.discount, t.terms.shipping].some((v) => v.trim() !== '') ||
  Object.values(t.fields).some((v) => v !== '') ||
  t.terms.received !== null ||
  t.title !== null ||
  t.place !== null ||
  t.ownerId !== null;

/** What the Sales tab shows. */
export type SalesView =
  | { at: 'list' }
  | { at: 'form' }
  /** `existed`: a second save found it. `won`: the person asked to close the sale. */
  | { at: 'deal'; id: string; existed?: boolean; won?: boolean }
  | { at: 'order'; order: StoreOrder };

export interface DealEntry {
  typed: DealTyped;
  /** One for each form: a second press after a lost answer finds the deal it made (AD-104). */
  requestId: string;
  busy: 'open' | 'won' | null;
  /** Why the last save was refused; a new object each time. */
  refused: { err: unknown } | null;
  view: SalesView;
  /** Deals made here so far: the lists read again when it grows. */
  saved: number;
}

export interface MadeDeal {
  id: string;
  existed: boolean;
  won: boolean;
}

export interface DealDraftsDeps {
  /** `POST /deals`. */
  create: (body: Record<string, unknown>) => Promise<{ id: string }>;
  newId: () => string;
}

/** The deal a refusal says was already made with this request. */
const existing = (err: unknown): string | null => {
  const e = err as { code?: string; body?: { id?: unknown } } | null;
  return e?.code === 'deal_exists' && typeof e.body?.id === 'string' ? e.body.id : null;
};

export class DealDrafts {
  private readonly entries = new Map<string, DealEntry>();
  private readonly listeners = new Set<() => void>();

  constructor(private readonly deps: DealDraftsDeps) {}

  subscribe = (f: () => void): (() => void) => {
    this.listeners.add(f);
    return () => this.listeners.delete(f);
  };

  /** The same object until something changes. */
  get = (key: string): DealEntry => {
    let e = this.entries.get(key);
    if (!e) {
      e = {
        typed: NOTHING_TYPED,
        requestId: this.deps.newId(),
        busy: null,
        refused: null,
        view: { at: 'list' },
        saved: 0,
      };
      this.entries.set(key, e);
    }
    return e;
  };

  /** Whether leaving the page would lose something. */
  hasWork = (): boolean =>
    [...this.entries.values()].some((e) => e.busy !== null || hasTyped(e.typed));

  type(key: string, change: Partial<DealTyped>): void {
    this.set(key, { typed: { ...this.get(key).typed, ...change } });
  }

  show(key: string, view: SalesView): void {
    this.set(key, { view });
  }

  /** The form is closed and what was typed goes; never while it saves. */
  discard(key: string): void {
    if (this.get(key).busy) return;
    this.set(key, { ...this.fresh(), view: { at: 'list' } });
  }

  /**
   * One save at a time. What it made closes the form: a deal in the pipeline goes back to the list, a
   * sale is shown. A refusal stays with what was typed. Null when it was refused.
   */
  async save(key: string, body: Record<string, unknown>, won: boolean): Promise<MadeDeal | null> {
    const { requestId, busy } = this.get(key);
    if (busy) return null;
    this.set(key, { busy: won ? 'won' : 'open', refused: null });
    let made: MadeDeal;
    try {
      const { id } = await this.deps.create({ requestId, ...body, ...(won ? { won } : {}) });
      made = { id, existed: false, won };
    } catch (err) {
      const id = existing(err);
      if (id === null) {
        this.set(this.keyOf(requestId) ?? key, { busy: null, refused: { err } });
        return null;
      }
      made = { id, existed: true, won };
    }
    // the conversation may have been joined into another one meanwhile
    const now = this.keyOf(requestId) ?? key;
    const { id, existed } = made;
    this.set(now, {
      ...this.fresh(),
      view: won || existed ? { at: 'deal', id, existed, won } : { at: 'list' },
      saved: this.get(now).saved + 1,
    });
    return made;
  }

  /** A conversation was joined into another: what is under way there stays, else this one goes to it. */
  move(from: string, to: string): void {
    const e = this.entries.get(from);
    if (!e || from === to) return;
    this.entries.delete(from);
    const there = this.entries.get(to);
    if (!there || (!there.busy && !hasTyped(there.typed))) this.entries.set(to, e);
    this.tell();
  }

  private fresh = () => ({
    typed: NOTHING_TYPED,
    requestId: this.deps.newId(),
    busy: null,
    refused: null,
  });

  private keyOf(requestId: string): string | undefined {
    for (const [key, e] of this.entries) if (e.requestId === requestId) return key;
    return undefined;
  }

  private set(key: string, change: Partial<DealEntry>): void {
    this.entries.set(key, { ...this.get(key), ...change });
    this.tell();
  }

  private tell(): void {
    for (const f of this.listeners) f();
  }
}
