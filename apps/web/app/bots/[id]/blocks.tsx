'use client';

import {
  BaseEdge,
  type Edge,
  type EdgeProps,
  getSmoothStepPath,
  Handle,
  MarkerType,
  type Node,
  type NodeProps,
  Position,
} from '@xyflow/react';
import { memo, type ReactNode, useMemo, useRef } from 'react';
import {
  type Flow,
  type Problem,
  problemTexts,
  type Step,
  type StepType,
  stepLabels,
} from '../../../lib/bots';
import {
  autoLayout,
  type BlockKind,
  type BlockNames,
  blockDescription,
  blockProblems,
  blockSize,
  edgeId,
  type Highlight,
  isBridgeArrow,
  kindOf,
  loopsWithoutWait,
  type Output,
  outputsOf,
  type Point,
  type Positions,
  previewOf,
  TRIGGER_ID,
  TRIGGER_SIZE,
  unreachableSteps,
} from '../../../lib/canvas';
import type { TraceBox } from '../../../lib/flow-trace';
import { useT } from '../../i18n';
import { VariableText } from '../../variable-field';
import { Icon, type IconName } from '../../visual';

// How a flow is drawn (49-flow-canvas): its blocks and arrows, the same on the editor's page and in
// a preview of the builder. What a block shows is decided in `lib/canvas.ts`.

const ICONS: Record<StepType, IconName> = {
  message: 'chat',
  question: 'question',
  menu: 'list',
  ai: 'spark',
  condition: 'branch',
  http: 'globe',
  tag: 'tag',
  deal: 'sales',
  handoff: 'user',
  department: 'team',
  end: 'flag',
  bridge: 'forward',
};

/** The icon of a kind of block in its colour, the same in the palette and on the board. */
export function StepIcon({ type }: { type: StepType | null }) {
  return (
    <span className={`cv-icon ${type ? kindOf(type) : 'trigger'}`} aria-hidden="true">
      <Icon name={type ? ICONS[type] : 'bolt'} size={15} />
    </span>
  );
}

export interface BlockData extends Record<string, unknown> {
  kind: BlockKind | 'trigger';
  type: StepType | null;
  title: string;
  stepId: string;
  preview: string;
  /** The variables the step can use; absent: none is called missing. */
  known?: ReadonlySet<string> | undefined;
  loose?: boolean;
  /** The line is not a text that takes variables. */
  plain?: boolean;
  outputs: Output[];
  isStart: boolean;
  unreachable: boolean;
  /** In a loop that may never wait for the customer. */
  endless: boolean;
  problems: string[];
  lit: boolean;
  proposed: boolean;
  waiting: boolean;
  /** Its panel is open. */
  opened: boolean;
  description: string;
  connectable: boolean;
  /** The last thing "Test" did here (116-flow-test-trace). */
  trace?: TraceBox | undefined;
  /** Opens the trace on an entry. */
  onTrace?: ((n: number) => void) | undefined;
  /** Keyboard focus reached the block: bring it into view. */
  onFocus?: ((id: string, el: HTMLElement) => void) | undefined;
}

export type BlockNode = Node<BlockData, 'block'>;

const Block = memo(function Block({ id, data, selected }: NodeProps<BlockNode>) {
  const tr = useT();
  const router = data.type === 'ai';
  const cls = [
    'cv-block',
    data.kind,
    router ? 'cv-router' : '',
    data.problems.length ? 'bad' : '',
    data.lit ? 'lit' : '',
    data.proposed ? 'proposed' : '',
    data.trace?.tone === 'bad' ? 'failed' : '',
    data.waiting ? 'waiting' : '',
    selected || data.opened ? 'selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const descId = `cv-desc-${id}`;
  return (
    <div className={cls}>
      {data.trace && (
        <button
          type="button"
          className={`cv-trace nodrag nopan ${data.trace.tone}`}
          title={data.trace.text}
          aria-label={tr('trace.traceOpenEntry', { text: data.trace.text })}
          onClick={(e) => {
            // the block under it would open its own panel over the test
            e.stopPropagation();
            data.onTrace?.(data.trace?.n ?? 0);
          }}
        >
          <span className="trace-n">{data.trace.n}</span>
          <span className="cv-trace-text">{data.trace.text}</span>
        </button>
      )}
      {data.type && (
        <Handle type="target" position={Position.Left} isConnectable={data.connectable} />
      )}
      {/* a click or a key here reaches the block's own click handler, on the board */}
      <button
        type="button"
        className="cv-head"
        aria-label={`${data.title} · ${data.stepId}${data.isStart ? tr('flow.start') : ''}`}
        aria-describedby={descId}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) data.onFocus?.(id, e.currentTarget);
        }}
      >
        <StepIcon type={data.type} />
        <span className="cv-type">{data.title}</span>
        {data.type && <span className="cv-id">{data.stepId}</span>}
        {data.isStart && <span className="badge">{tr('flow.start2')}</span>}
        {data.waiting && data.trace?.tone !== 'bad' && (
          <span className="badge neutral">{tr('common.waiting')}</span>
        )}
      </button>
      <span id={descId} className="sr">
        {data.description}
      </span>
      {data.preview && (
        <p className="cv-preview">
          {data.plain ? (
            data.preview
          ) : (
            <VariableText text={data.preview} known={data.known} loose={data.loose} />
          )}
        </p>
      )}
      {data.unreachable && <p className="cv-warn">{tr('flow.noBlockLeadsToThisOne')}</p>}
      {data.endless && <p className="cv-warn">{tr('flow.loopMayNotWait')}</p>}
      {data.problems.map((p) => (
        <p key={p} className="cv-problem">
          {p}
        </p>
      ))}
      {data.outputs.length > 0 && (
        <ul className="cv-outs">
          {data.outputs.map((o) => (
            <li key={o.handle} className={o.target ? 'on' : o.required ? 'missing' : 'off'}>
              <span>{o.target ? o.label : (o.emptyLabel ?? o.label)}</span>
              <Handle
                type="source"
                position={Position.Right}
                id={o.handle}
                isConnectable={data.connectable}
              />
            </li>
          ))}
          {router && <li className="fixed">{tr('flow.attendantAlwaysAvailable')}</li>}
        </ul>
      )}
      {!data.type && (
        <Handle
          type="source"
          position={Position.Right}
          id="start"
          isConnectable={data.connectable}
        />
      )}
    </div>
  );
});

export interface ArrowData extends Record<string, unknown> {
  /** Puts a block between the two; absent on a board that is only read. */
  onInsert?: ((edge: string, at: Point) => void) | undefined;
  /** Absent on the trigger's arrow, which always leads to the start. */
  onRemove?: ((edge: string) => void) | undefined;
}
export type ArrowEdge = Edge<ArrowData, 'arrow'>;

function ArrowButton({
  label,
  x,
  y,
  shown,
  onPress,
  children,
}: {
  label: string;
  x: number;
  y: number;
  /** Selected: always seen, and reached by Tab. */
  shown: boolean;
  onPress: (at: Point) => void;
  children: ReactNode;
}) {
  return (
    // biome-ignore lint/a11y/useSemanticElements: it is drawn inside the arrow's SVG, so the pointer goes from the arrow to it without leaving the arrow
    <g
      className="cv-arrow-button"
      role="button"
      aria-label={label}
      tabIndex={shown ? 0 : -1}
      transform={`translate(${x} ${y})`}
      onClick={(e) => {
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        onPress({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' && e.key !== ' ') return;
        e.preventDefault();
        e.stopPropagation();
        const r = e.currentTarget.getBoundingClientRect();
        onPress({ x: r.left + r.width / 2, y: r.top + r.height / 2 });
      }}
    >
      <title>{label}</title>
      <circle r="11" />
      <g transform="translate(-7 -7) scale(.584)">{children}</g>
    </g>
  );
}

const Arrow = memo(function Arrow({
  id,
  data,
  selected,
  markerEnd,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
}: EdgeProps<ArrowEdge>) {
  const tr = useT();
  const [path, x, y] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
    borderRadius: 12,
  });
  const { onInsert, onRemove } = data ?? {};
  const two = !!selected && !!onRemove;
  return (
    <>
      <BaseEdge path={path} {...(markerEnd ? { markerEnd } : {})} interactionWidth={24} />
      {onInsert && (
        <ArrowButton
          label={tr('flow.addBlockHere')}
          x={two ? x - 14 : x}
          y={y}
          shown={!!selected}
          onPress={(at) => onInsert(id, at)}
        >
          <Icon name="plus" size={24} />
        </ArrowButton>
      )}
      {two && (
        <ArrowButton
          label={tr('flow.removeArrow')}
          x={x + 14}
          y={y}
          shown
          onPress={() => onRemove?.(id)}
        >
          <Icon name="trash" size={24} />
        </ArrowButton>
      )}
    </>
  );
});

export const nodeTypes = { block: Block };
export const edgeTypes = { arrow: Arrow };

/** Start first, then in insertion order: the Tab order of the blocks (criterion 5). */
export const orderedIds = (flow: Flow) => [
  ...(flow.steps[flow.start] ? [flow.start] : []),
  ...Object.keys(flow.steps).filter((k) => k !== flow.start),
];

/** The same object while its JSON stays the same, so memos skip unchanged props (review 2). */
function useStable<T>(value: T): T {
  const ref = useRef<{ key: string; value: T }>({ key: JSON.stringify(value), value });
  const key = JSON.stringify(value);
  if (key !== ref.current.key) ref.current = { key, value };
  return ref.current.value;
}

export interface DrawnFlow {
  flow: Flow;
  positions: Positions;
  problems?: Problem[] | undefined;
  /** The variables each step can use, once known (96-flow-variables). */
  known?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  names: BlockNames;
  /** The workspace has no AI agent to choose; absent while that is not known. */
  noAiAgents?: boolean | undefined;
  entryText: string;
  canManage: boolean;
  /** The path of "Test" (criterion 11). */
  highlight?: Highlight | null;
  /** What the builder proposes to add or change. */
  proposal?: Highlight | null;
  waiting?: string | null;
  /** The block whose panel is open. */
  opened?: string | null;
  onFocus?: ((id: string, el: HTMLElement) => void) | undefined;
  /** What "Test" did at each step. */
  trace?: Readonly<Record<string, TraceBox>> | null;
  onTrace?: ((n: number) => void) | undefined;
}

const NONE: Problem[] = [];

/** The blocks of a flow, as the board draws them. */
export function useBlocks({
  flow,
  positions,
  problems = NONE,
  known,
  names,
  noAiAgents = false,
  entryText,
  canManage,
  highlight = null,
  proposal = null,
  waiting = null,
  opened = null,
  onFocus,
  trace = null,
  onTrace,
}: DrawnFlow): BlockNode[] {
  const tr = useT();
  const named = useStable(names);
  const light = useStable(highlight);
  const proposed = useStable(proposal);
  const traced = useStable(trace);
  return useMemo(() => {
    const orphans = new Set(unreachableSteps(flow));
    const loops = new Set(loopsWithoutWait(flow));
    const lit = new Set(light?.nodes ?? []);
    const changed = new Set(proposed?.nodes ?? []);
    const byStep = new Map<string, string[]>();
    for (const p of problems) {
      if (!p.stepId) continue;
      const list = byStep.get(p.stepId) ?? [];
      const text = problemTexts(tr)[p.code] ?? p.code;
      if (!list.includes(text)) list.push(text);
      byStep.set(p.stepId, list);
    }
    const startMissing =
      problems.some((p) => p.code === 'missing_start') || !flow.steps[flow.start];
    const auto =
      Object.keys(flow.steps).every((k) => Object.hasOwn(positions, k)) &&
      Object.hasOwn(positions, TRIGGER_ID)
        ? {}
        : autoLayout(tr, flow);
    const at = (id: string): Point =>
      (Object.hasOwn(positions, id) ? positions[id] : auto[id]) ?? { x: 0, y: 0 };
    const nodes: BlockNode[] = [
      {
        id: TRIGGER_ID,
        type: 'block',
        position: at(TRIGGER_ID),
        deletable: false,
        style: { width: TRIGGER_SIZE.w },
        data: {
          kind: 'trigger',
          type: null,
          title: tr('flow.trigger'),
          stepId: '',
          preview: entryText,
          outputs: [],
          isStart: false,
          unreachable: false,
          endless: false,
          problems:
            startMissing && Object.keys(flow.steps).length > 0
              ? [problemTexts(tr).missing_start ?? 'missing_start']
              : [],
          lit: lit.size > 0,
          proposed: false,
          waiting: false,
          opened: opened === TRIGGER_ID,
          description: flow.steps[flow.start]
            ? tr('flow.startsAtStart', { start: flow.start })
            : tr('flow.noStartingStep'),
          connectable: canManage,
          onFocus,
        },
      },
    ];
    const byHeight = Object.keys(traced ?? {})
      .filter((id) => flow.steps[id])
      .sort((a, b) => at(a).y - at(b).y);
    for (const id of orderedIds(flow)) {
      const step = flow.steps[id] as Step;
      const own = blockProblems(tr, step, byStep.get(id) ?? [], noAiAgents);
      nodes.push({
        id,
        type: 'block',
        position: at(id),
        deletable: false,
        style: { width: blockSize(tr, step).w },
        data: {
          kind: kindOf(step.type),
          type: step.type,
          title: stepLabels(tr)[step.type],
          stepId: id,
          preview:
            step.type === 'ai'
              ? (named.agents[step.agentId] ?? (step.agentId ? tr('flow.agentNotFound') : ''))
              : previewOf(tr, step, named),
          known: known?.get(id),
          loose: step.type === 'http',
          plain: ['condition', 'tag', 'bridge', 'ai'].includes(step.type),
          outputs: outputsOf(tr, step),
          isStart: flow.start === id,
          unreachable: orphans.has(id),
          endless: loops.has(id),
          problems: own,
          lit: lit.has(id),
          proposed: changed.has(id),
          waiting: waiting === id,
          opened: opened === id,
          description: blockDescription(tr, flow, id),
          connectable: canManage,
          onFocus,
          trace: traced?.[id],
          onTrace,
        },
        // the box is over the block, and must not go under the one above it, traced or not
        ...(traced?.[id] ? { zIndex: 1 + byHeight.indexOf(id) } : {}),
      });
    }
    return nodes;
  }, [
    flow,
    positions,
    problems,
    known,
    named,
    noAiAgents,
    entryText,
    canManage,
    light,
    proposed,
    waiting,
    opened,
    onFocus,
    traced,
    onTrace,
    tr,
  ]);
}

/** The arrows of a flow; `selected` is the id of the one picked on the board. */
export function useArrows(
  { flow, highlight = null, proposal = null }: DrawnFlow,
  selected: string | null,
  actions: ArrowData,
): ArrowEdge[] {
  const tr = useT();
  const light = useStable(highlight);
  const proposed = useStable(proposal);
  const { onInsert, onRemove } = actions;
  return useMemo(() => {
    const lit = new Set(light?.edges ?? []);
    const changed = new Set(proposed?.edges ?? []);
    const arrow = (
      source: string,
      handle: string,
      target: string,
      label: string,
      cls: string[],
    ): ArrowEdge => {
      const id = edgeId(source, handle);
      return {
        id,
        source,
        sourceHandle: handle,
        target,
        type: 'arrow',
        deletable: false,
        // the board keeps the picked arrow itself: a selection box picks only blocks
        selectable: false,
        selected: selected === id,
        className: [...cls, selected === id ? 'selected' : ''].filter(Boolean).join(' '),
        markerEnd: { type: MarkerType.ArrowClosed },
        ariaLabel: `${label} → ${target}`,
        data: { onInsert, onRemove: source === TRIGGER_ID ? undefined : onRemove },
      };
    };
    const out: ArrowEdge[] = [];
    if (flow.steps[flow.start]) {
      out.push(
        arrow(TRIGGER_ID, 'start', flow.start, tr('flow.trigger'), [
          light && light.nodes.length > 0 ? 'lit' : '',
        ]),
      );
    }
    for (const [id, step] of Object.entries(flow.steps)) {
      for (const o of outputsOf(tr, step)) {
        if (!o.target || !flow.steps[o.target]) continue;
        const eid = edgeId(id, o.handle);
        out.push(
          arrow(id, o.handle, o.target, o.label, [
            isBridgeArrow(flow, id, o.target) ? 'bridge' : '',
            lit.has(eid) ? 'lit' : '',
            changed.has(eid) ? 'proposed' : '',
          ]),
        );
      }
    }
    return out;
  }, [flow, light, proposed, selected, onInsert, onRemove, tr]);
}
