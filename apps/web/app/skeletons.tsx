'use client';

// The shapes several screens show while they load (102-loading-skeletons). Each is drawn with the
// elements and classes of what replaces it; a shape of one screen only stays in that screen.
import { Bone, Bones, boneWidth, Card, Skeleton } from '@superbaileys/ui';
import type { ReactNode } from 'react';
import { useT } from './i18n';
import { Icon } from './visual';

/** The list of conversations. */
export function ConversationsSkeleton() {
  return (
    <Skeleton>
      <ul>
        <Bones n={8}>
          {(i) => (
            <li>
              <button type="button" className="thread-row">
                <span className="avatar">
                  <Bone kind="circle" w={42} />
                </span>
                <span className="row1">
                  <span className="name">
                    <Bone w={90 + ((i * 37) % 70)} />
                  </span>
                  <span className="time">
                    <Bone w={34} />
                  </span>
                </span>
                <span className="preview">
                  <Bone w={boneWidth(i)} />
                </span>
                <span className="meta">
                  <span className="tag">
                    <Bone w={56} />
                  </span>
                  <Bone w={70} />
                </span>
              </button>
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

/** A few messages, theirs and ours. */
export function MessagesSkeleton({ n = 6 }: { n?: number }) {
  return (
    <Bones n={n}>
      {(i) => (
        <div className={i % 3 === 1 ? 'bubble out' : 'bubble'}>
          <div>
            <Bone w={120 + ((i * 83) % 170)} />
          </div>
          <div className="foot">
            <Bone w={32} />
          </div>
        </div>
      )}
    </Bones>
  );
}

/** A conversation being opened: its header, messages and message box. The way back works meanwhile. */
export function ChatSkeleton({ onBack, phone }: { onBack: () => void; phone: boolean }) {
  const tr = useT();
  return (
    // no name: the region called "Conversation" is one that can be used
    <section className="chat" aria-busy="true">
      <header>
        <button type="button" className="back" onClick={onBack}>
          <Icon name="back" />
          <span className="sr">{tr('common.conversations')}</span>
        </button>
        <Skeleton>
          <span className="avatar">
            <Bone kind="circle" w="100%" h={36} />
          </span>
          <div className="contact">
            <h2>
              <Bone w={150} />
            </h2>
            <div className="sub">
              <Bone w={190} />
              <span className="owner">
                <Bone w={110} />
              </span>
            </div>
          </div>
          <div className="actions">
            {(phone ? [92, 44] : [96, 92, 104, 104, 44]).map((w, i) => (
              // biome-ignore lint/suspicious/noArrayIndexKey: shapes have no id and never move
              <Bone key={i} kind="button" w={w} />
            ))}
          </div>
        </Skeleton>
      </header>
      <Skeleton label="">
        <div className="chat-body">
          <div className="chat-main">
            <div className="timeline timeline-loading">
              <MessagesSkeleton />
            </div>
            <div className="composer">
              <textarea disabled />
              <div className="bar">
                <Bone kind="button" w={110} />
                <span className="spacer" />
                <Bone kind="button" w={92} />
              </div>
            </div>
          </div>
        </div>
      </Skeleton>
    </section>
  );
}

/** Who did what and when, on a contact or a deal. */
export function ActivitySkeleton() {
  return (
    <Skeleton>
      <ul className="activity">
        <Bones n={4}>
          {(i) => (
            <li>
              <Bone w={`${35 + ((i * 13) % 30)}%`} />
              <Bone w={96} />
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

/** A label over its field, `n` times. */
export function FieldBones({ n }: { n: number }) {
  return (
    <Bones n={n}>
      {(i) => (
        <div className="bone-field">
          <Bone w={70 + ((i * 29) % 50)} />
          <Bone kind="field" w="100%" />
        </div>
      )}
    </Bones>
  );
}

/** Names with their value under them, as in `dl.facts` and `dl.field-list`. */
export function FactBones({ n, list = 'facts' }: { n: number; list?: 'facts' | 'field-list' }) {
  return (
    <dl className={list}>
      <Bones n={n}>
        {(i) => (
          <div>
            <dt>
              <Bone w={62} />
            </dt>
            <dd>
              <Bone w={86 + ((i * 31) % 50)} />
            </dd>
          </div>
        )}
      </Bones>
    </dl>
  );
}

/** Switches with the line that explains each. */
export function SwitchBones({ n }: { n: number }) {
  return (
    <Bones n={n}>
      {(i) => (
        <div className="bot-switch">
          <span className="ui-switch">
            <Bone kind="button" w={38} h={22} />
            <span className="ui-switch-text">
              <Bone w={150 + ((i * 47) % 60)} />
              <span className="ui-switch-desc">
                <Bone w="100%" />
                <Bone w="60%" />
              </span>
            </span>
          </span>
        </div>
      )}
    </Bones>
  );
}

/** A card with a title still unknown. */
export function CardBones({ children, action }: { children: ReactNode; action?: number }) {
  return (
    <Card title={<Bone w={110} />} actions={action ? <Bone kind="button" w={action} /> : undefined}>
      {children}
    </Card>
  );
}

/** Rows of a name and a line under it, in the list the classes say. */
export function PairsSkeleton({
  n = 4,
  list,
  row,
  label,
}: {
  n?: number;
  /** Class of the list. */
  list: string;
  /** Around the two lines, when the real row is a button. */
  row?: string;
  label?: string;
}) {
  return (
    <Skeleton {...(label ? { label } : {})}>
      <ul className={list}>
        <Bones n={n}>
          {(i) => {
            const lines = (
              <>
                <strong>
                  <Bone w={110 + ((i * 41) % 80)} />
                </strong>
                <span className="muted">
                  <Bone w={96} />
                </span>
              </>
            );
            return (
              <li>
                {row === undefined ? (
                  lines
                ) : (
                  <button type="button" className={row}>
                    {lines}
                  </button>
                )}
              </li>
            );
          }}
        </Bones>
      </ul>
    </Skeleton>
  );
}

/** The cards of deals of a list or of a column. */
export function DealBones({ n, card }: { n: number; card?: boolean }) {
  return (
    <Bones n={n}>
      {(i) => (
        <li className={card ? 'card' : undefined}>
          <div className="deal-bone">
            <strong className="deal-title">
              <Bone w={boneWidth(i)} />
            </strong>
            <span className="muted">
              <Bone w="50%" />
            </span>
            <span className="deal-meta">
              <Bone w={62} />
              <Bone w={48} />
            </span>
          </div>
        </li>
      )}
    </Bones>
  );
}

/** The one list of Settings (`Rows`). */
export function RowsSkeleton({
  n = 5,
  state = true,
  sorted,
}: {
  n?: number;
  state?: boolean;
  sorted?: boolean;
}) {
  return (
    <Skeleton>
      <table className={sorted ? 'rows rows-sorted' : 'rows'}>
        <thead>
          <tr>
            {sorted && <th className="sort-cell" />}
            <th>
              <Bone w={64} />
            </th>
            {state && (
              <th>
                <Bone w={48} />
              </th>
            )}
            <th />
          </tr>
        </thead>
        <tbody>
          <Bones n={n}>
            {(i) => (
              <tr>
                {sorted && (
                  <td className="sort-cell">
                    <Bone w={16} />
                  </td>
                )}
                <td>
                  <Bone w={`min(${boneWidth(i)}, ${130 + ((i * 41) % 90)}px)`} />
                  <div className="muted">
                    <Bone w="min(35%, 190px)" />
                  </div>
                </td>
                {state && (
                  <td>
                    <Bone w={64} />
                  </td>
                )}
                <td className="row-end">
                  <button type="button" className="row-open">
                    <Bone w={12} />
                  </button>
                </td>
              </tr>
            )}
          </Bones>
        </tbody>
      </table>
    </Skeleton>
  );
}

/** Tools to turn on or off, each with the line that explains it. */
export function ToolBones({ n }: { n: number }) {
  return (
    <div className="tool-list">
      <Bones n={n}>
        {(i) => (
          <span className="ui-switch tool-row">
            <Bone kind="button" w={38} h={22} />
            <span className="ui-switch-text">
              <Bone w={110 + ((i * 53) % 80)} />
              <span className="ui-switch-desc">
                <Bone w={180 + ((i * 71) % 90)} />
              </span>
            </span>
          </span>
        )}
      </Bones>
    </div>
  );
}

/** The registered things of Integrations: servers, credentials, webhooks. */
export function ItemsSkeleton() {
  return (
    <Skeleton>
      <ul className="mcp-list">
        <Bones n={3}>
          {(i) => (
            <li className="mcp-item">
              <div className="mcp-head">
                <div>
                  <strong>
                    <Bone w={110 + ((i * 41) % 80)} />
                  </strong>
                  <span className="muted mcp-url">
                    <Bone w={210} />
                  </span>
                  <span className="muted">
                    <Bone w={90} />
                  </span>
                </div>
                <div className="row-actions">
                  <Bone kind="button" w={70} />
                  <Bone kind="button" w={40} />
                </div>
              </div>
            </li>
          )}
        </Bones>
      </ul>
    </Skeleton>
  );
}

/** The products to pick from, under the search. */
export function PickBones() {
  return (
    <>
      <Bone kind="field" w="100%" />
      <ul className="product-list pick-list">
        <Bones n={5}>
          {(i) => (
            <li>
              <div className="product-name">
                <Bone w={130 + ((i * 47) % 90)} />
                <span className="muted">
                  <Bone w={96} />
                </span>
              </div>
              <Bone kind="button" w={92} />
            </li>
          )}
        </Bones>
      </ul>
    </>
  );
}

/** The operation modes as cards (`ModeCards`). */
export function ModeBones({ n = 2 }: { n?: number }) {
  return (
    <div className="mode-cards">
      <div className="mode-legend">
        <Bone w={150} />
      </div>
      <div>
        <Bones n={n}>
          {() => (
            // the real card is a label around its control
            <div className="mode-card mode-shape">
              <span className="mode-icon">
                <Bone kind="circle" w={26} />
              </span>
              <strong>
                <Bone w={92} />
              </strong>
              <span className="muted">
                <Bone w="100%" />
                <Bone w="70%" />
              </span>
            </div>
          )}
        </Bones>
      </div>
    </div>
  );
}
