'use client';

import { Menu, Modal, SidePanel } from '@superbaileys/ui';
import {
  type Connection,
  type Edge,
  Handle,
  MarkerType,
  type Node,
  type NodeChangeset,
  type NodeProps,
  Position,
  ReactFlow,
  ReactFlowProvider,
  useReactFlow,
} from '@xyflow/react';
import {
  type DragEvent,
  type KeyboardEvent,
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import {
  type Flow,
  type Problem,
  problemTexts,
  type Step,
  type StepType,
  stepLabels,
} from '../../../lib/bots';
import {
  addBlock,
  autoLayout,
  type BlockNames,
  blockDescription,
  blockSize,
  connect,
  disconnect,
  edgeId,
  type Highlight,
  isBridgeArrow,
  missingOutputs,
  type Output,
  outputsOf,
  type Point,
  type Positions,
  previewOf,
  stepPalette,
  TRIGGER_ID,
  TRIGGER_SIZE,
  unreachableSteps,
} from '../../../lib/canvas';
import { shortcut } from '../../../lib/shortcuts';
import { useT } from '../../i18n';
import { Tip } from '../../keys';
import { Icon } from '../../visual';
import { VariableText } from './variable-field';

// The flow canvas (49-flow-canvas): the bot's flow as blocks and arrows. Every rule of what a
// block shows and what an edit does lives in `lib/canvas.ts`; this file only draws and listens.

const SHEET_MEDIA = '(max-width: 820px)';
const DRAG_TYPE = 'application/x-superbaileys-step';
const FIT = { padding: '24px', maxZoom: 1 } as const;

interface BlockData extends Record<string, unknown> {
  kind: 'trigger' | 'step';
  title: string;
  stepId: string;
  preview: string;
  /** The variables the step can use; absent: none is called missing. */
  known?: ReadonlySet<string> | undefined;
  loose?: boolean;
  /** The line is not a text that takes variables. */
  plain?: boolean;
  outputs: Output[];
  router: boolean;
  isStart: boolean;
  unreachable: boolean;
  problems: string[];
  lit: boolean;
  proposed: boolean;
  waiting: boolean;
  description: string;
  connectable: boolean;
  onOpen: (id: string) => void;
  /** Keyboard focus reached the block: bring it into view (review 1). */
  onFocus: (id: string, el: HTMLElement) => void;
}

type BlockNode = Node<BlockData, 'block'>;

const Block = memo(function Block({ id, data, selected }: NodeProps<BlockNode>) {
  const tr = useT();
  const cls = [
    'cv-block',
    data.kind === 'trigger' ? 'cv-trigger' : '',
    data.router ? 'cv-router' : '',
    data.problems.length ? 'bad' : '',
    data.lit ? 'lit' : '',
    data.proposed ? 'proposed' : '',
    data.waiting ? 'waiting' : '',
    selected ? 'selected' : '',
  ]
    .filter(Boolean)
    .join(' ');
  const descId = `cv-desc-${id}`;
  return (
    <div className={cls}>
      {data.kind === 'step' && (
        <Handle type="target" position={Position.Left} isConnectable={data.connectable} />
      )}
      <button
        type="button"
        className="cv-head nodrag-click"
        aria-label={`${data.title} · ${data.stepId}${data.isStart ? tr('flow.start') : ''}`}
        aria-describedby={descId}
        onClick={() => data.onOpen(id)}
        onFocus={(e) => {
          if (e.currentTarget.matches(':focus-visible')) data.onFocus(id, e.currentTarget);
        }}
      >
        <span className="cv-type">{data.title}</span>
        {data.kind === 'step' && <span className="cv-id">{data.stepId}</span>}
        {data.isStart && <span className="badge">{tr('flow.start2')}</span>}
        {data.waiting && <span className="badge neutral">{tr('common.waiting')}</span>}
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
          {data.router && <li className="fixed">{tr('flow.attendantAlwaysAvailable')}</li>}
        </ul>
      )}
      {data.kind === 'trigger' && (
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

const nodeTypes = { block: Block };

export type PanelKind = { kind: 'step'; id: string } | { kind: 'trigger' } | { kind: 'test' };

export interface FlowCanvasProps {
  flow: Flow;
  positions: Positions;
  onChange: (flow: Flow, positions: Positions) => void;
  problems: Problem[];
  /** The variables each step can use, once known (96-flow-variables). */
  known?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  names: BlockNames;
  entryText: string;
  canManage: boolean;
  /** "Test" lit path, or a Builder proposal later (criteria 11, 12). */
  highlight: Highlight | null;
  proposal?: Highlight | null;
  waiting: string | null;
  panel: PanelKind | null;
  onPanel: (p: PanelKind | null) => void;
  renderStep: (id: string) => ReactNode;
  /** Removes a block, from the menu of its panel; absent for who only reads. */
  onRemoveStep?: ((id: string) => void) | undefined;
  trigger: ReactNode;
  tester: ReactNode;
}

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Board {...props} />
    </ReactFlowProvider>
  );
}

/** The same object while its JSON stays the same, so memos skip unchanged props (review 2). */
function useStable<T>(value: T): T {
  const ref = useRef<{ key: string; value: T }>({ key: JSON.stringify(value), value });
  const key = JSON.stringify(value);
  if (key !== ref.current.key) ref.current = { key, value };
  return ref.current.value;
}

function useSheet(): boolean {
  const [sheet, setSheet] = useState(false);
  useEffect(() => {
    const q = window.matchMedia(SHEET_MEDIA);
    const on = () => setSheet(q.matches);
    on();
    q.addEventListener('change', on);
    return () => q.removeEventListener('change', on);
  }, []);
  return sheet;
}

/** Start first, then in insertion order: the Tab order of the blocks (criterion 5). */
const orderedIds = (flow: Flow) => [
  ...(flow.steps[flow.start] ? [flow.start] : []),
  ...Object.keys(flow.steps).filter((k) => k !== flow.start),
];

function Board({
  flow,
  positions,
  onChange,
  problems,
  known,
  names,
  entryText,
  canManage,
  highlight,
  proposal,
  waiting,
  panel,
  onPanel,
  renderStep,
  onRemoveStep,
  trigger,
  tester,
}: FlowCanvasProps) {
  const tr = useT();
  const rf = useReactFlow();
  const sheet = useSheet();
  const wrap = useRef<HTMLDivElement>(null);
  const [edgeSel, setEdgeSel] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const live = useRef({ flow, positions });
  live.current = { flow, positions };

  const open = useCallback((id: string) => {
    setEdgeSel(null);
    onPanelRef.current(id === TRIGGER_ID ? { kind: 'trigger' } : { kind: 'step', id });
  }, []);
  /** Nobody moved the board or opened a block yet: it keeps showing the whole flow when its size changes. */
  const untouched = useRef(true);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(later);
      // after xyflow read the new size; none while the tab is closed
      later = setTimeout(() => {
        if (untouched.current && el.clientWidth > 0) void rf.fitView(FIT);
      }, 60);
    });
    seen.observe(el);
    return () => {
      clearTimeout(later);
      seen.disconnect();
    };
  }, [rf]);
  if (panel) untouched.current = false;
  const onPanelRef = useRef(onPanel);
  onPanelRef.current = onPanel;
  /**
   * Tab to a block outside the view: the browser scrolls xyflow's clipped pane, which xyflow
   * does not track, so undo that scroll and pan to the block instead (review 1).
   */
  const reveal = useCallback(
    (id: string, el: HTMLElement) => {
      const pane = el.closest<HTMLElement>('.react-flow');
      if (pane) {
        pane.scrollTop = 0;
        pane.scrollLeft = 0;
      }
      const zoom = rf.getZoom();
      void rf.fitView({ nodes: [{ id }], minZoom: zoom, maxZoom: zoom, duration: 150 });
    },
    [rf],
  );

  const stableNames = useStable(names);
  const stableLight = useStable(highlight);
  const stableProposal = useStable(proposal ?? null);

  const selectedId =
    panel?.kind === 'step' ? panel.id : panel?.kind === 'trigger' ? TRIGGER_ID : null;

  const base = useMemo<BlockNode[]>(() => {
    const orphans = new Set(unreachableSteps(flow));
    const lit = new Set(stableLight?.nodes ?? []);
    const proposed = new Set(stableProposal?.nodes ?? []);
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
        selected: selectedId === TRIGGER_ID,
        style: { width: TRIGGER_SIZE.w },
        data: {
          kind: 'trigger',
          title: tr('flow.trigger'),
          stepId: '',
          preview: entryText,
          outputs: [],
          router: false,
          isStart: false,
          unreachable: false,
          problems:
            startMissing && Object.keys(flow.steps).length > 0
              ? [problemTexts(tr).missing_start ?? 'missing_start']
              : [],
          lit: lit.size > 0,
          proposed: false,
          waiting: false,
          description: flow.steps[flow.start]
            ? tr('flow.startsAtStart', { start: flow.start })
            : tr('flow.noStartingStep'),
          connectable: canManage,
          onOpen: open,
          onFocus: reveal,
        },
      },
    ];
    for (const id of orderedIds(flow)) {
      const step = flow.steps[id] as Step;
      const own = [...(byStep.get(id) ?? [])];
      if (missingOutputs(tr, step)) own.push(tr('flow.chooseWhereItGoes2'));
      nodes.push({
        id,
        type: 'block',
        position: at(id),
        deletable: false,
        selected: selectedId === id,
        style: { width: blockSize(tr, step).w },
        data: {
          kind: 'step',
          title: stepLabels(tr)[step.type],
          stepId: id,
          preview:
            step.type === 'ai'
              ? (stableNames.agents[step.agentId] ?? (step.agentId ? tr('flow.agentNotFound') : ''))
              : previewOf(tr, step, stableNames),
          known: known?.get(id),
          loose: step.type === 'http',
          plain: ['condition', 'tag', 'bridge', 'ai'].includes(step.type),
          outputs: outputsOf(tr, step),
          router: step.type === 'ai',
          isStart: flow.start === id,
          unreachable: orphans.has(id),
          problems: own,
          lit: lit.has(id),
          proposed: proposed.has(id),
          waiting: waiting === id,
          description: blockDescription(tr, flow, id),
          connectable: canManage,
          onOpen: open,
          onFocus: reveal,
        },
      });
    }
    return nodes;
  }, [
    flow,
    positions,
    problems,
    known,
    stableNames,
    entryText,
    canManage,
    stableLight,
    stableProposal,
    waiting,
    selectedId,
    open,
    reveal,
    tr,
  ]);

  const [nodes, setNodes] = useState<BlockNode[]>(base);
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return base.map((n) => {
        const p = old.get(n.id);
        if (!p) return n;
        // a block being dragged keeps its live position until the drop (review 2)
        return {
          ...n,
          ...(p.measured ? { measured: p.measured } : {}),
          ...(p.dragging ? { position: p.position, dragging: true } : {}),
        };
      });
    });
  }, [base]);

  const edges = useMemo<Edge[]>(() => {
    const lit = new Set(stableLight?.edges ?? []);
    const proposed = new Set(stableProposal?.edges ?? []);
    const out: Edge[] = [];
    if (flow.steps[flow.start]) {
      out.push({
        id: edgeId(TRIGGER_ID, 'start'),
        source: TRIGGER_ID,
        sourceHandle: 'start',
        target: flow.start,
        deletable: false,
        selectable: false,
        className: stableLight && stableLight.nodes.length > 0 ? 'lit' : undefined,
        markerEnd: { type: MarkerType.ArrowClosed },
      });
    }
    for (const [id, step] of Object.entries(flow.steps)) {
      for (const o of outputsOf(tr, step)) {
        if (!o.target || !flow.steps[o.target]) continue;
        const eid = edgeId(id, o.handle);
        const cls = [
          isBridgeArrow(flow, id, o.target) ? 'bridge' : '',
          lit.has(eid) ? 'lit' : '',
          proposed.has(eid) ? 'proposed' : '',
          edgeSel === eid ? 'selected' : '',
        ]
          .filter(Boolean)
          .join(' ');
        out.push({
          id: eid,
          source: id,
          sourceHandle: o.handle,
          target: o.target,
          type: 'smoothstep',
          deletable: false,
          selected: edgeSel === eid,
          className: cls || undefined,
          markerEnd: { type: MarkerType.ArrowClosed },
          ariaLabel: `${o.label} → ${o.target}`,
        });
      }
    }
    return out;
  }, [flow, stableLight, stableProposal, edgeSel, tr]);

  const onNodesChange = useCallback((changes: NodeChangeset<BlockNode>) => {
    for (const c of changes) if (c.type === 'remove') changes.remove(c);
    setNodes((ns) => changes.applyTo(ns));
  }, []);

  const onConnect = useCallback(
    (c: Connection) => {
      if (!canManage || !c.source || !c.target) return;
      untouched.current = false;
      const { flow: f, positions: p } = live.current;
      onChange(connect(f, c.source, c.sourceHandle ?? 'next', c.target), p);
    },
    [canManage, onChange],
  );

  const place = useCallback(
    (type: StepType, at?: Point) => {
      const { flow: f, positions: p } = live.current;
      let point = at;
      if (!point) {
        const r = wrap.current?.getBoundingClientRect();
        point = r
          ? rf.screenToFlowPosition({ x: r.left + r.width / 2 - 120, y: r.top + r.height / 2 - 40 })
          : { x: 0, y: 0 };
      }
      const added = addBlock(tr, f, p, type, point);
      onChange(added.flow, added.positions);
      setEdgeSel(null);
      onPanelRef.current({ kind: 'step', id: added.id });
    },
    [onChange, rf, tr],
  );

  function onDrop(e: DragEvent) {
    const type = e.dataTransfer.getData(DRAG_TYPE) as StepType;
    if (!type || !canManage) return;
    e.preventDefault();
    place(type, rf.screenToFlowPosition({ x: e.clientX, y: e.clientY }));
  }

  function onKeyDown(e: KeyboardEvent) {
    const keys = [shortcut('board-delete-arrow').keys.key, 'Backspace'];
    if (!canManage || !edgeSel || !keys.includes(e.key)) return;
    const t = e.target as HTMLElement;
    if (t.closest('input, textarea, select, [contenteditable="true"], dialog')) return;
    e.preventDefault();
    const [source, ...rest] = edgeSel.split(':');
    const { flow: f, positions: p } = live.current;
    onChange(disconnect(f, source as string, rest.join(':')), p);
    setEdgeSel(null);
  }

  const empty = Object.keys(flow.steps).length === 0;
  const tiles = (onPick: (t: StepType) => void, draggable: boolean) => (
    <ul className="cv-tiles">
      {stepPalette(tr).map((t) => (
        <li key={t.type}>
          <button
            type="button"
            className="cv-tile"
            draggable={draggable}
            onDragStart={(e) => {
              e.dataTransfer.setData(DRAG_TYPE, t.type);
              e.dataTransfer.effectAllowed = 'copy';
            }}
            onClick={() => onPick(t.type)}
          >
            {t.label}
          </button>
        </li>
      ))}
    </ul>
  );

  const title =
    panel?.kind === 'test'
      ? tr('common.test')
      : panel?.kind === 'trigger'
        ? tr('flow.trigger')
        : panel?.kind === 'step' && flow.steps[panel.id]
          ? `${stepLabels(tr)[(flow.steps[panel.id] as Step).type]} · ${panel.id}`
          : '';

  return (
    <div className="side-panel-host cv-host">
      <div className="cv-main">
        <div className="cv-toolbar" role="toolbar" aria-label={tr('flow.flowBoard')}>
          {canManage && sheet && (
            <button type="button" onClick={() => setPalette(true)}>
              <Icon name="plus" size={16} /> {tr('flow.addBlock')}
            </button>
          )}
          <Tip label={tr('flow.zoomIn')}>
            <button
              type="button"
              className="icon"
              aria-label={tr('flow.zoomIn')}
              onClick={() => {
                untouched.current = false;
                void rf.zoomIn();
              }}
            >
              +
            </button>
          </Tip>
          <Tip label={tr('flow.zoomOut')}>
            <button
              type="button"
              className="icon"
              aria-label={tr('flow.zoomOut')}
              onClick={() => {
                untouched.current = false;
                void rf.zoomOut();
              }}
            >
              −
            </button>
          </Tip>
          <Tip label={tr('flow.fitToScreen')}>
            <button
              type="button"
              className="icon"
              aria-label={tr('flow.fitToScreen')}
              onClick={() => void rf.fitView(FIT)}
            >
              ⤢
            </button>
          </Tip>
          {canManage && (
            <button
              type="button"
              onClick={() => {
                const heights = Object.fromEntries(nodes.map((n) => [n.id, n.measured?.height]));
                onChange(flow, autoLayout(tr, flow, heights));
                setTimeout(() => void rf.fitView(FIT), 50);
              }}
            >
              {tr('flow.tidyUp')}
            </button>
          )}
          {canManage && (
            <button
              type="button"
              className={panel?.kind === 'test' ? 'primary' : undefined}
              onClick={() => onPanel({ kind: 'test' })}
            >
              {tr('common.test')}
            </button>
          )}
        </div>
        <div className="cv-body">
          {canManage && !sheet && (
            <nav className="cv-palette" aria-label={tr('flow.blocks')}>
              {tiles((t) => place(t), true)}
            </nav>
          )}
          {/* biome-ignore lint/a11y/noStaticElementInteractions: it receives palette drops and the arrow-delete key of the board inside; every action also has a button */}
          <div
            ref={wrap}
            className="cv-board"
            tabIndex={-1}
            onKeyDown={onKeyDown}
            onDragOver={(e) => {
              if (e.dataTransfer.types.includes(DRAG_TYPE)) {
                e.preventDefault();
                e.dataTransfer.dropEffect = 'copy';
              }
            }}
            onDrop={onDrop}
          >
            {empty && (
              <p className="cv-empty">
                {sheet ? tr('flow.tapAddBlockToStart') : tr('flow.dragABlockFromThePalette')}
              </p>
            )}
            <ReactFlow<BlockNode, Edge>
              nodes={nodes}
              edges={edges}
              nodeTypes={nodeTypes}
              onNodesChange={onNodesChange}
              onNodeDragStart={() => {
                untouched.current = false;
              }}
              onNodeDragStop={(_e, _n, moved) => {
                const next = { ...live.current.positions };
                for (const m of moved)
                  next[m.id] = { x: Math.round(m.position.x), y: Math.round(m.position.y) };
                onChange(live.current.flow, next);
              }}
              onNodeClick={(_e, n) => open(n.id)}
              onEdgeClick={(_e, edge) => {
                if (edge.source === TRIGGER_ID) return;
                setEdgeSel(edge.id);
                wrap.current?.focus();
              }}
              onMoveStart={(e) => {
                // a move with no event is ours
                if (e) untouched.current = false;
              }}
              onPaneClick={() => setEdgeSel(null)}
              onConnect={onConnect}
              isValidConnection={(c) => c.source !== c.target}
              connectionRadius={40}
              fitView
              fitViewOptions={FIT}
              nodesDraggable={canManage}
              nodesConnectable={canManage}
              nodesFocusable={false}
              edgesFocusable={false}
              elementsSelectable
              disableKeyboardA11y
              deleteKeyCode={null}
              selectionKeyCode={null}
              multiSelectionKeyCode={null}
              zoomActivationKeyCode={null}
              zoomOnScroll={false}
              zoomOnPinch
              zoomOnDoubleClick={false}
              panOnScroll={false}
              preventScrolling={false}
              panOnDrag
              minZoom={0.2}
              maxZoom={1.6}
              translateExtent={[
                [-100_000, -100_000],
                [100_000, 100_000],
              ]}
              proOptions={{ hideAttribution: true }}
            />
          </div>
        </div>
      </div>
      <SidePanel
        open={panel !== null}
        onClose={() => onPanel(null)}
        title={title}
        actions={
          panel?.kind === 'step' &&
          flow.steps[panel.id] &&
          onRemoveStep && (
            <Menu
              label={tr('flow.blockOptions')}
              items={[
                {
                  id: 'remove',
                  label: tr('flow.remove'),
                  icon: <Icon name="trash" size={18} />,
                  danger: true,
                  onSelect: () => onRemoveStep(panel.id),
                },
              ]}
            />
          )
        }
      >
        {panel?.kind === 'step' && flow.steps[panel.id] && renderStep(panel.id)}
        {panel?.kind === 'trigger' && trigger}
        <div hidden={panel?.kind !== 'test'} className="cv-tester">
          {tester}
        </div>
      </SidePanel>
      {palette && (
        <Modal
          label={tr('flow.addBlock')}
          title={tr('flow.addBlock')}
          onClose={() => setPalette(false)}
        >
          {tiles((t) => {
            setPalette(false);
            place(t);
          }, false)}
        </Modal>
      )}
    </div>
  );
}
