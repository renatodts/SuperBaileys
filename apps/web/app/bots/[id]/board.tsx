'use client';

import { ContextMenu, Menu, type MenuItem, Modal, SidePanel } from '@superbaileys/ui';
import {
  Background,
  type Connection,
  type FinalConnectionState,
  MiniMap,
  type NodeChangeset,
  ReactFlow,
  ReactFlowProvider,
  SelectionMode,
  useReactFlow,
  useViewport,
} from '@xyflow/react';
import {
  type DragEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { type Step, type StepType, stepLabels } from '../../../lib/bots';
import {
  addBlock,
  addConnected,
  autoLayout,
  type Board,
  besideOf,
  type Clip,
  connect,
  copyBlocks,
  disconnect,
  edgeStart,
  forgetSteps,
  GRID,
  goesOn,
  insertBlock,
  isFull,
  moveBlocks,
  moveInto,
  type Point,
  pasteBlocks,
  removeBlocks,
  STEP_LIMIT,
  snapped,
  TRIGGER_ID,
} from '../../../lib/canvas';
import {
  ariaKeys,
  type EditorPlace,
  editorShortcut,
  type FlowShortcutId,
  shortcutLabels,
} from '../../../lib/shortcuts';
import { useT } from '../../i18n';
import { Keycaps, ShortcutsDialog, Tip, useMac } from '../../keys';
import { EmptyState, MoreMenu, Sep } from '../../ui';
import { Icon, type IconName } from '../../visual';
import {
  type ArrowEdge,
  type BlockNode,
  type DrawnFlow,
  edgeTypes,
  nodeTypes,
  useArrows,
  useBlocks,
} from './blocks';
import { BlockList, BlockPicker, DRAG_TYPE } from './palette';

// The canvas of a flow's page (98-flow-editor-full-page, AD-122): it fills the window, and the
// tools, the list of blocks and the panels float over it. Every rule of what an edit does is in
// `lib/canvas.ts`, and of which key does what in `lib/shortcuts.ts`; this file draws and listens.

const SHEET_MEDIA = '(max-width: 820px)';
const TOOL_KEY = 'sb:flow-tool';
const MAP_KEY = 'sb:flow-minimap';
/** What the floating parts take from each side of the canvas, in pixels. */
const ROOM = { top: 84, bottom: 80, palette: 276, panel: 404, edge: 24 };
/** With the left button too: the Hand tool, or Space held. */
const PAN_ANY = [0, 1];
const PAN_MIDDLE = [1];
const SNAP: [number, number] = [GRID, GRID];
const ZOOM_WHEEL = ['Meta', 'Control'];
const MANY_KEYS = ['Shift', 'Meta', 'Control'];
const FAR: [[number, number], [number, number]] = [
  [-100_000, -100_000],
  [100_000, 100_000],
];

export type PanelKind = { kind: 'step'; id: string } | { kind: 'trigger' } | { kind: 'test' };

/** A choice kept in this browser; a private window simply forgets it. */
function useKept(key: string, first: string): [string, (v: string) => void] {
  const [value, setValue] = useState(first);
  useEffect(() => {
    try {
      const kept = window.localStorage.getItem(key);
      if (kept) setValue(kept);
    } catch {
      // storage is off
    }
  }, [key]);
  const keep = useCallback(
    (v: string) => {
      setValue(v);
      try {
        window.localStorage.setItem(key, v);
      } catch {
        // storage is off
      }
    },
    [key],
  );
  return [value, keep];
}

export function useSheet(): boolean {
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

/** Where the person is, for `editorShortcut`. */
function placeNow(boardVisible: boolean): EditorPlace {
  const el = document.activeElement;
  const focus = (): EditorPlace['focus'] => {
    if (!el || el === document.body || el === document.documentElement) return 'canvas';
    const typed = el instanceof HTMLInputElement && el.type !== 'checkbox';
    if (typed || el.matches('textarea, select, [contenteditable="true"]')) return 'field';
    const panel = el.closest('dialog');
    if (panel) return panel === el ? 'panel' : 'control';
    return el.matches('button, a, summary, input, [role="button"]') ? 'button' : 'canvas';
  };
  return {
    boardVisible,
    focus: focus(),
    modal: !!document.querySelector('dialog:modal'),
    menu: !!document.querySelector(':popover-open:not(.tip, .toasts)'),
    text: !!window.getSelection()?.toString(),
  };
}

const soft = (ms: number) =>
  window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : ms;

export interface FlowBoardProps extends Omit<DrawnFlow, 'opened' | 'onFocus'> {
  /** Records and shows an edit; false when it was refused. */
  edit: (next: Board) => boolean;
  /** The canvas is what is on screen: not the settings, nor a proposal of the builder. */
  visible: boolean;
  panel: PanelKind | null;
  onPanel: (p: PanelKind | null) => void;
  /** Another panel (the builder) is open at the right. */
  beside: boolean;
  onCloseBeside: () => void;
  /** Changes when the flow was read again from the server: what was copied is forgotten. */
  loads: number;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onSave: () => void;
  /** Tells the person what happened; `undoable` adds "Undo" to the message. */
  onSay: (text: string, undoable?: boolean) => void;
  renderStep: (id: string) => ReactNode;
  trigger: ReactNode;
  tester: ReactNode;
  /** A block to bring into view; a new `seq` asks again. */
  show?: { id: string; seq: number } | null;
}

export function FlowBoard(props: FlowBoardProps) {
  return (
    <ReactFlowProvider>
      <Canvas {...props} />
    </ReactFlowProvider>
  );
}

/** Where the list of blocks was asked for, and what the block picked there is linked to. */
interface Picking {
  at: Point;
  point: Point;
  link?: { source: string; handle: string };
  /** In the middle of the arrow, not at its end. */
  between?: boolean;
}

interface Asked {
  at: Point;
  point: Point;
  on: 'canvas' | 'blocks' | 'arrow';
}

function Canvas({
  edit,
  visible,
  panel,
  onPanel,
  beside,
  onCloseBeside,
  loads,
  canUndo,
  canRedo,
  onUndo,
  onRedo,
  onSave,
  onSay,
  renderStep,
  trigger,
  tester,
  show = null,
  ...drawn
}: FlowBoardProps) {
  const { flow, positions, canManage } = drawn;
  const tr = useT();
  const mac = useMac();
  const rf = useReactFlow<BlockNode, ArrowEdge>();
  const sheet = useSheet();
  const wrap = useRef<HTMLDivElement>(null);
  const [tool, setTool] = useKept(TOOL_KEY, 'select');
  const [map, setMap] = useKept(MAP_KEY, 'on');
  const [space, setSpace] = useState(false);
  const [arrow, setArrow] = useState<string | null>(null);
  const [palette, setPalette] = useState(false);
  const [picking, setPicking] = useState<Picking | null>(null);
  const [asked, setAsked] = useState<Asked | null>(null);
  const [keys, setKeys] = useState(false);
  const hand = tool === 'hand' || space;
  const live = useRef({ flow, positions });
  live.current = { flow, positions };
  const clip = useRef<Clip | null>(null);
  /** The mouse over the canvas, where a paste goes. */
  const pointer = useRef<Point | null>(null);
  /** The blocks to select once an edit put them on the board. */
  const pickNext = useRef<Set<string> | null>(null);
  /** Nobody moved the canvas or opened a block yet: it keeps showing the whole flow. */
  const untouched = useRef(true);

  const openedId =
    panel?.kind === 'step' ? panel.id : panel?.kind === 'trigger' ? TRIGGER_ID : null;
  const room = {
    top: ROOM.top,
    bottom: ROOM.bottom,
    left: !sheet && palette ? ROOM.palette : 0,
    right: !sheet && (panel || beside) ? ROOM.panel : 0,
  };
  const roomNow = useRef(room);
  roomNow.current = room;

  const fit = useCallback(
    (ids?: string[], duration = soft(200)) => {
      const r = roomNow.current;
      void rf.fitView({
        padding: {
          top: `${r.top}px`,
          bottom: `${r.bottom}px`,
          left: `${r.left + ROOM.edge}px`,
          right: `${r.right + ROOM.edge}px`,
        },
        maxZoom: 1,
        duration,
        ...(ids ? { nodes: ids.map((id) => ({ id })) } : {}),
      });
    },
    [rf],
  );
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(later);
      // after xyflow read the new size
      later = setTimeout(() => {
        // at once: an animation begins later, and on a canvas hidden meanwhile (a proposal, another
        // tab) it divides by a width of zero, which breaks the page
        if (untouched.current && el.clientWidth > 0) fit(undefined, 0);
      }, 60);
    });
    seen.observe(el);
    return () => {
      clearTimeout(later);
      seen.disconnect();
    };
  }, [fit]);

  /** Brings a block into the part of the canvas nothing covers (criterion 4). */
  const reveal = useCallback(
    (id: string) => {
      const el = wrap.current?.querySelector(`.react-flow__node[data-id="${CSS.escape(id)}"]`);
      const all = wrap.current?.getBoundingClientRect();
      if (!el || !all?.width) return;
      const r = el.getBoundingClientRect();
      const box = el.querySelector('.cv-trace')?.getBoundingClientRect();
      const top = box ? box.top : r.top;
      const free = roomNow.current;
      const map = wrap.current?.querySelector('.react-flow__minimap')?.getBoundingClientRect();
      const end =
        map && r.right > map.left && r.left < map.right
          ? map.top - all.top - ROOM.edge
          : all.height - free.bottom;
      const by = moveInto(
        { x: r.left - all.left, y: top - all.top, w: r.width, h: r.bottom - top },
        {
          x: free.left + ROOM.edge,
          y: free.top,
          w: all.width - free.left - free.right - 2 * ROOM.edge,
          h: end - free.top,
        },
      );
      if (!by.x && !by.y) return;
      const v = rf.getViewport();
      void rf.setViewport({ x: v.x + by.x, y: v.y + by.y, zoom: v.zoom }, { duration: soft(200) });
    },
    [rf],
  );
  /**
   * Tab to a block outside the view: the browser scrolls xyflow's clipped pane, which xyflow does
   * not track, so undo that scroll and move the canvas instead.
   */
  const onFocus = useCallback(
    (id: string, el: HTMLElement) => {
      const pane = el.closest<HTMLElement>('.react-flow');
      if (pane) {
        pane.scrollTop = 0;
        pane.scrollLeft = 0;
      }
      reveal(id);
    },
    [reveal],
  );

  const shown: DrawnFlow = { ...drawn, opened: openedId, onFocus };
  const base = useBlocks(shown);
  const [nodes, setNodes] = useState<BlockNode[]>(base);
  useEffect(() => {
    const next = pickNext.current;
    pickNext.current = null;
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n]));
      return base.map((n) => {
        const p = old.get(n.id);
        const selected = next ? next.has(n.id) : p?.selected === true;
        if (!p) return { ...n, selected };
        // a block being dragged keeps its live position until the drop
        return {
          ...n,
          selected,
          ...(p.measured ? { measured: p.measured } : {}),
          ...(p.dragging ? { position: p.position, dragging: true } : {}),
        };
      });
    });
  }, [base]);
  const onNodesChange = useCallback((changes: NodeChangeset<BlockNode>) => {
    for (const c of changes) if (c.type === 'remove') changes.remove(c);
    setNodes((ns) => changes.applyTo(ns));
  }, []);

  const picked = nodes.filter((n) => n.selected).map((n) => n.id);
  const pickedKey = picked.join(' ');
  const pick = useCallback((ids: readonly string[]) => {
    const want = new Set(ids);
    setNodes((ns) =>
      ns.map((n) => (!!n.selected === want.has(n.id) ? n : { ...n, selected: want.has(n.id) })),
    );
  }, []);

  useEffect(() => {
    if (!show) return;
    untouched.current = false;
    // after a phone's sheet closed, so the canvas has its room back
    const later = setTimeout(() => {
      // readable and picked out, even when the whole flow was on screen
      pick([show.id]);
      fit([show.id]);
    }, 80);
    return () => clearTimeout(later);
  }, [show, pick, fit]);

  // a panel shows one block, so it goes when others are picked (criterion 12)
  // biome-ignore lint/correctness/useExhaustiveDependencies: only a change of the selection closes it
  useEffect(() => {
    if (pickedKey) setArrow(null);
    if (openedId && pickedKey && pickedKey !== openedId) onPanel(null);
  }, [pickedKey]);
  // opened from elsewhere too: a refused save, a new block
  useEffect(() => {
    if (!openedId) return;
    untouched.current = false;
    pick([openedId]);
    // once the panel is open and a new block was measured
    const later = setTimeout(() => {
      if (!window.matchMedia(SHEET_MEDIA).matches) reveal(openedId);
    }, 80);
    return () => clearTimeout(later);
  }, [openedId, pick, reveal]);
  // the panel of a block an undo took away
  useEffect(() => {
    if (panel?.kind === 'step' && !flow.steps[panel.id]) onPanel(null);
  }, [flow, panel, onPanel]);

  const stepsBefore = useRef({ flow, loads });
  useEffect(() => {
    const before = stepsBefore.current;
    stepsBefore.current = { flow, loads };
    if (before.loads !== loads) {
      clip.current = null;
      setPicking(null);
      setAsked(null);
      setArrow(null);
    } else if (clip.current && before.flow !== flow) {
      const gone = Object.keys(before.flow.steps).filter((id) => !flow.steps[id]);
      clip.current = forgetSteps(tr, clip.current, gone);
    }
  }, [flow, loads, tr]);

  /** The middle of what is seen of the canvas, on the window. */
  function middle(): Point {
    const all = wrap.current?.getBoundingClientRect();
    if (!all) return { x: 0, y: 0 };
    return {
      x: all.left + (room.left + all.width - room.right) / 2,
      y: all.top + (room.top + all.height - room.bottom) / 2,
    };
  }
  const toFlow = (at: Point): Point => rf.screenToFlowPosition(at, { snapToGrid: false });

  /** Shows an added block and opens its panel; says so when the flow has no room for it. */
  function added(make: () => Board & { id: string }) {
    if (isFull(live.current.flow)) {
      onSay(tr('flow.tooManyBlocks', { max: STEP_LIMIT }));
      return;
    }
    const next = make();
    if (!edit({ flow: next.flow, positions: next.positions })) return;
    setArrow(null);
    onPanel({ kind: 'step', id: next.id });
  }
  function place(type: StepType, at?: Point) {
    const { flow: f, positions: p } = live.current;
    const m = toFlow(middle());
    added(() => addBlock(tr, f, p, type, at ?? { x: m.x - 120, y: m.y - 40 }));
  }
  function placePicked(type: StepType) {
    if (!picking) return;
    const { link, between, point } = picking;
    setPicking(null);
    if (!link) place(type, point);
    else if (between)
      added(() =>
        insertBlock(tr, live.current, link.source, link.handle, type, {
          x: point.x - 120,
          y: point.y - 30,
        }),
      );
    else
      added(() =>
        addConnected(tr, live.current, link.source, link.handle, type, {
          x: point.x,
          y: point.y - 20,
        }),
      );
  }

  /** What a key or a menu acts on: the selection, else the open block, else the focused one. */
  function targets(): string[] {
    if (picked.length > 0) return picked;
    if (openedId) return [openedId];
    const at = document.activeElement?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    return at ? [at] : [];
  }
  function remove(ids: readonly string[]) {
    const { flow: f, positions: p } = live.current;
    const steps = ids.filter((id) => f.steps[id]);
    if (steps.length === 0) return;
    if (edit(removeBlocks({ flow: f, positions: p }, steps)))
      onSay(tr('flow.blocksRemoved', { n: steps.length }), true);
  }
  const removeArrow = useRef((_id: string) => {});
  removeArrow.current = (id) => {
    const { source, handle } = edgeStart(id);
    const { flow: f, positions: p } = live.current;
    if (source === TRIGGER_ID || !f.steps[source]) return;
    if (!edit({ flow: disconnect(f, source, handle), positions: p })) return;
    setArrow(null);
    onSay(tr('flow.arrowRemoved'), true);
  };
  function put(from: Clip, at: Point) {
    const next = pasteBlocks(tr, live.current, from, at);
    if (!next) {
      onSay(tr('flow.tooManyBlocks', { max: STEP_LIMIT }));
      return;
    }
    pickNext.current = new Set(next.ids);
    if (!edit({ flow: next.flow, positions: next.positions })) {
      pickNext.current = null;
      return;
    }
    if (openedId) onPanel(null);
    setArrow(null);
  }
  function duplicate(ids: readonly string[]) {
    const copy = copyBlocks(live.current, ids);
    if (copy) put(copy, besideOf(copy));
  }
  function copy(ids: readonly string[]) {
    const made = copyBlocks(live.current, ids);
    if (!made) return;
    clip.current = made;
    onSay(tr('flow.blocksCopied', { n: Object.keys(made.steps).length }));
  }
  function paste(at?: Point) {
    if (clip.current) put(clip.current, at ?? toFlow(pointer.current ?? middle()));
  }
  function selectAll() {
    setArrow(null);
    pick(nodes.map((n) => n.id));
  }
  function tidy() {
    const heights = Object.fromEntries(nodes.map((n) => [n.id, n.measured?.height]));
    const at = autoLayout(tr, live.current.flow, heights);
    const next = Object.fromEntries(Object.entries(at).map(([id, p]) => [id, snapped(p)]));
    if (edit({ flow: live.current.flow, positions: next })) setTimeout(() => fit(), 50);
  }
  function zoomTo(level: number) {
    untouched.current = false;
    const m = middle();
    const from = toFlow(m);
    const all = wrap.current?.getBoundingClientRect();
    if (!all) return;
    void rf.setViewport(
      { x: m.x - all.left - from.x * level, y: m.y - all.top - from.y * level, zoom: level },
      { duration: soft(150) },
    );
  }
  const zoomBy = (by: number) => zoomTo(Math.min(2, Math.max(0.1, rf.getZoom() * by)));
  const togglePalette = () => setPalette((on) => !on);

  function act(id: FlowShortcutId, e: KeyboardEvent) {
    const step = (id === 'flow-move-far' ? 5 : 1) * GRID;
    switch (id) {
      case 'flow-select':
        return setTool('select');
      case 'flow-hand':
        return setTool('hand');
      case 'flow-pan':
        return setSpace(true);
      case 'flow-zoom-in':
        return zoomBy(1.2);
      case 'flow-zoom-out':
        return zoomBy(1 / 1.2);
      case 'flow-zoom-100':
        return zoomTo(1);
      case 'flow-fit':
        return fit();
      case 'flow-fit-selection': {
        const ids = targets();
        return ids.length > 0 ? fit(ids) : undefined;
      }
      case 'flow-minimap':
        return setMap(map === 'on' ? 'off' : 'on');
      case 'flow-help':
        return setKeys(true);
      case 'flow-select-all':
        return selectAll();
      case 'flow-open': {
        const [one, more] = targets();
        if (!one || more) return;
        return onPanel(one === TRIGGER_ID ? { kind: 'trigger' } : { kind: 'step', id: one });
      }
      case 'flow-close':
        if (palette) setPalette(false);
        else if (panel) onPanel(null);
        else if (beside) onCloseBeside();
        else {
          pick([]);
          setArrow(null);
        }
        return;
      case 'flow-save':
        return onSave();
    }
    if (!canManage) return;
    switch (id) {
      case 'flow-add':
        return togglePalette();
      case 'flow-test':
        return onPanel({ kind: 'test' });
      case 'flow-undo':
        return onUndo();
      case 'flow-redo':
        return onRedo();
      case 'flow-duplicate':
        return duplicate(targets());
      case 'flow-copy':
        return copy(targets());
      case 'flow-paste':
        return paste();
      case 'flow-remove':
        return arrow ? removeArrow.current(arrow) : remove(targets());
      case 'flow-move':
      case 'flow-move-far': {
        const dx = e.code === 'ArrowLeft' ? -step : e.code === 'ArrowRight' ? step : 0;
        const dy = e.code === 'ArrowUp' ? -step : e.code === 'ArrowDown' ? step : 0;
        const { flow: f, positions: p } = live.current;
        const ids = targets();
        if (ids.length > 0) edit({ flow: f, positions: moveBlocks(p, ids, dx, dy) });
      }
    }
  }
  const onKey = useRef((_e: KeyboardEvent) => {});
  onKey.current = (e) => {
    if (e.defaultPrevented) return;
    if (space && e.code === 'Space') {
      e.preventDefault();
      return;
    }
    const id = editorShortcut(e, placeNow(visible));
    if (!id) return;
    // the browser keeps what the page has nothing to do with
    if (id === 'flow-copy' && targets().length === 0) return;
    e.preventDefault();
    act(id, e);
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => onKey.current(e);
    const up = (e: KeyboardEvent) => {
      if (e.code === 'Space') setSpace(false);
    };
    const away = () => setSpace(false);
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    window.addEventListener('blur', away);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up);
      window.removeEventListener('blur', away);
    };
  }, []);

  const openPicker = useRef((_p: Picking) => {});
  openPicker.current = (p) => {
    if (canManage) setPicking(p);
  };
  const actions = useMemo(
    () =>
      canManage
        ? {
            onInsert: (id: string, at: Point) =>
              openPicker.current({
                at,
                point: rf.screenToFlowPosition(at, { snapToGrid: false }),
                link: edgeStart(id),
                between: true,
              }),
            onRemove: (id: string) => removeArrow.current(id),
          }
        : {},
    [canManage, rf],
  );
  const edges = useArrows(shown, arrow, actions);
  // an undo or an edit in the panel may take the selected arrow away
  const arrowGone = !!arrow && !edges.some((e) => e.id === arrow);
  useEffect(() => {
    if (arrowGone) setArrow(null);
  }, [arrowGone]);

  function onConnect(c: Connection) {
    if (!c.source || !c.target) return;
    untouched.current = false;
    const { flow: f, positions: p } = live.current;
    edit({ flow: connect(f, c.source, c.sourceHandle ?? 'next', c.target), positions: p });
  }
  /** An arrow dropped on a block goes to it; on nothing, it asks which block goes there. */
  function onConnectEnd(e: MouseEvent | TouchEvent, state: FinalConnectionState) {
    const from = state.fromHandle;
    if (!canManage || state.toHandle || !from || from.type !== 'source') return;
    const touch = 'changedTouches' in e ? e.changedTouches[0] : e;
    if (!touch) return;
    const at = { x: touch.clientX, y: touch.clientY };
    const over = document.elementFromPoint(at.x, at.y);
    const link = { source: from.nodeId, handle: from.id ?? 'next' };
    const block = over?.closest<HTMLElement>('.react-flow__node')?.dataset.id;
    if (block) {
      if (block !== link.source)
        onConnect({ ...link, sourceHandle: link.handle, target: block, targetHandle: null });
    } else if (over && wrap.current?.contains(over)) {
      // after this release, which would close the list as a click outside of it
      const point = toFlow(at);
      setTimeout(() => setPicking({ at, point, link }));
    }
  }
  function onDrop(e: DragEvent) {
    const type = e.dataTransfer.getData(DRAG_TYPE) as StepType;
    if (!type || !canManage) return;
    e.preventDefault();
    place(type, toFlow({ x: e.clientX, y: e.clientY }));
  }
  function ask(
    e: { clientX: number; clientY: number; preventDefault: () => void },
    on: Asked['on'],
  ) {
    e.preventDefault();
    const at = { x: e.clientX, y: e.clientY };
    setAsked({ at, point: toFlow(at), on });
  }

  const label = shortcutLabels(tr);
  const addLabel = label['flow-add'];
  const cap = (id: FlowShortcutId) => <Keycaps id={id} mac={mac} />;
  const line = (
    id: FlowShortcutId,
    icon: IconName,
    onSelect: () => void,
    more: Partial<MenuItem> = {},
  ): MenuItem => ({
    id,
    label: label[id],
    icon: <Icon name={icon} size={16} />,
    hint: cap(id),
    onSelect,
    ...more,
  });
  function askedItems(on: Asked['on'], point: Point): MenuItem[] {
    if (on === 'arrow' && arrow) {
      const { source } = edgeStart(arrow);
      return [
        {
          id: 'insert',
          label: tr('flow.addBlockHere'),
          icon: <Icon name="plus" size={16} />,
          onSelect: () => asked && actions.onInsert?.(arrow, asked.at),
        },
        ...(source === TRIGGER_ID
          ? []
          : [line('flow-remove', 'trash', () => removeArrow.current(arrow), { danger: true })]),
      ];
    }
    if (on === 'blocks') {
      const [one] = picked;
      const step = picked.length === 1 && one && flow.steps[one] ? one : null;
      const steps = picked.some((id) => flow.steps[id]);
      return [
        ...(picked.length === 1 && one
          ? [
              line('flow-open', 'settings', () =>
                onPanel(one === TRIGGER_ID ? { kind: 'trigger' } : { kind: 'step', id: one }),
              ),
            ]
          : []),
        ...(canManage && step && flow.start !== step
          ? [
              {
                id: 'start',
                label: tr('flow.startHere'),
                icon: <Icon name="play" size={16} />,
                onSelect: () => {
                  const now = live.current;
                  edit({ flow: { ...now.flow, start: step }, positions: now.positions });
                },
              },
            ]
          : []),
        ...(canManage && steps
          ? [
              line('flow-duplicate', 'plus', () => duplicate(picked)),
              line('flow-copy', 'copy', () => copy(picked)),
              line('flow-remove', 'trash', () => remove(picked), { danger: true }),
            ]
          : []),
      ];
    }
    return [
      ...(canManage
        ? [
            {
              id: 'add',
              label: tr('flow.addBlockHere'),
              icon: <Icon name="plus" size={16} />,
              onSelect: () => asked && setPicking({ at: asked.at, point }),
            },
            line('flow-paste', 'copy', () => paste(point), { disabled: !clip.current }),
          ]
        : []),
      line('flow-select-all', 'cursor', selectAll),
      line('flow-fit', 'fit', () => fit()),
      ...(canManage
        ? [
            {
              id: 'tidy',
              label: tr('flow.tidyUp'),
              icon: <Icon name="tidy" size={16} />,
              onSelect: tidy,
            },
          ]
        : []),
    ];
  }

  const askedLabel = (a: Asked) =>
    a.on === 'canvas' ? tr('flow.flowBoard') : tr('flow.selection');
  const button = (
    id: FlowShortcutId,
    icon: IconName,
    onClick: () => void,
    more: { pressed?: boolean; disabled?: boolean; name?: string } = {},
  ) => (
    <Tip label={more.name ?? label[id]} shortcut={id}>
      <button
        type="button"
        className="icon"
        aria-label={more.name ?? label[id]}
        aria-keyshortcuts={ariaKeys(id)}
        aria-pressed={more.pressed}
        disabled={more.disabled}
        onClick={onClick}
      >
        <Icon name={icon} size={18} />
      </button>
    </Tip>
  );
  const zooms: MenuItem[] = [
    { id: '50', label: '50%', onSelect: () => zoomTo(0.5) },
    { id: '100', label: '100%', hint: cap('flow-zoom-100'), onSelect: () => zoomTo(1) },
    { id: '200', label: '200%', onSelect: () => zoomTo(2) },
    { id: 'fit', label: label['flow-fit'], hint: cap('flow-fit'), onSelect: () => fit() },
    {
      id: 'fit-selection',
      label: label['flow-fit-selection'],
      hint: cap('flow-fit-selection'),
      disabled: picked.length === 0,
      onSelect: () => fit(picked),
    },
  ];
  const tidyButton = (
    <Tip label={tr('flow.tidyUp')}>
      <button type="button" className="icon" aria-label={tr('flow.tidyUp')} onClick={tidy}>
        <Icon name="tidy" size={18} />
      </button>
    </Tip>
  );

  const step = panel?.kind === 'step' ? flow.steps[panel.id] : undefined;
  const title =
    panel?.kind === 'test'
      ? tr('common.test')
      : panel?.kind === 'trigger'
        ? tr('flow.trigger')
        : panel?.kind === 'step' && step
          ? `${stepLabels(tr)[step.type]} · ${panel.id}`
          : '';
  const steps = Object.keys(flow.steps).length;

  return (
    <div
      className={[
        'fe-flow',
        hand ? 'hand' : '',
        room.right ? 'with-panel' : '',
        palette ? 'with-palette' : '',
      ]
        .filter(Boolean)
        .join(' ')}
    >
      {/* biome-ignore lint/a11y/noStaticElementInteractions: it takes the blocks dragged from the list and follows the mouse; every action also has a button and a key */}
      <div
        ref={wrap}
        className="cv-board"
        tabIndex={-1}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes(DRAG_TYPE)) {
            e.preventDefault();
            e.dataTransfer.dropEffect = 'copy';
          }
        }}
        onDrop={onDrop}
        onPointerMove={(e) => {
          pointer.current = { x: e.clientX, y: e.clientY };
        }}
        onPointerLeave={() => {
          pointer.current = null;
        }}
      >
        <ReactFlow<BlockNode, ArrowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onNodeDragStart={() => {
            untouched.current = false;
          }}
          onNodeDragStop={(_e, _n, moved) => {
            const { flow: f, positions: p } = live.current;
            const next = { ...p };
            for (const m of moved)
              next[m.id] = { x: Math.round(m.position.x), y: Math.round(m.position.y) };
            edit({ flow: f, positions: next });
          }}
          onNodeClick={(e, n) => {
            // xyflow already took the block in or out of the selection
            if (!(e.shiftKey || e.metaKey || e.ctrlKey)) {
              setArrow(null);
              pick([n.id]);
              onPanel(n.id === TRIGGER_ID ? { kind: 'trigger' } : { kind: 'step', id: n.id });
            }
            // after a click of the mouse, Space moves the canvas and does not press the block
            if (e.detail > 0) wrap.current?.focus({ preventScroll: true });
          }}
          onNodeContextMenu={(e, n) => {
            // who only reads has nothing to do with several blocks
            if (!canManage && n.selected && picked.length > 1) return e.preventDefault();
            if (!n.selected) pick([n.id]);
            ask(e, 'blocks');
          }}
          onEdgeClick={(_e, edge) => {
            pick([]);
            if (openedId) onPanel(null);
            setArrow(edge.id);
            wrap.current?.focus({ preventScroll: true });
          }}
          onEdgeContextMenu={(e, edge) => {
            if (!canManage) return;
            pick([]);
            setArrow(edge.id);
            ask(e, 'arrow');
          }}
          onPaneClick={() => {
            setArrow(null);
            if (openedId) onPanel(null);
            wrap.current?.focus({ preventScroll: true });
          }}
          onPaneContextMenu={(e) => ask(e, 'canvas')}
          onSelectionStart={() => wrap.current?.focus({ preventScroll: true })}
          onMoveStart={(e) => {
            // a move with no event is ours
            if (e) untouched.current = false;
          }}
          onConnect={onConnect}
          onConnectEnd={onConnectEnd}
          isValidConnection={(c) => c.source !== c.target}
          connectionRadius={40}
          nodesDraggable={canManage && !hand}
          nodesConnectable={canManage && !hand}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable
          selectNodesOnDrag={false}
          selectionOnDrag={!hand}
          selectionMode={SelectionMode.Partial}
          snapToGrid
          snapGrid={SNAP}
          disableKeyboardA11y
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={MANY_KEYS}
          panActivationKeyCode={null}
          zoomActivationKeyCode={ZOOM_WHEEL}
          panOnScroll
          panOnScrollSpeed={1}
          zoomOnScroll={false}
          zoomOnPinch
          zoomOnDoubleClick={false}
          panOnDrag={hand ? PAN_ANY : PAN_MIDDLE}
          minZoom={0.1}
          maxZoom={2}
          translateExtent={FAR}
          proOptions={{ hideAttribution: true }}
        >
          <Background gap={GRID * 2} size={1.6} />
          {!sheet && map === 'on' && (
            <MiniMap<BlockNode>
              pannable
              zoomable
              ariaLabel={tr('flow.minimap')}
              nodeColor={(n) => `var(--cv-${n.data.kind})`}
              nodeBorderRadius={12}
              onClick={(_e, p) =>
                void rf.setCenter(p.x, p.y, { zoom: rf.getZoom(), duration: soft(150) })
              }
            />
          )}
        </ReactFlow>
      </div>

      {steps === 0 && (
        <div className="fe-empty">
          <EmptyState icon="bot" title={tr('flow.emptyFlow')} text={tr('flow.emptyFlowText')}>
            {canManage && !palette && (
              <button type="button" className="primary" onClick={() => setPalette(true)}>
                <Icon name="plus" size={16} /> {tr('flow.addBlock')}
              </button>
            )}
          </EmptyState>
        </div>
      )}

      {canManage && palette && !sheet && (
        <section className="fe-card fe-palette" aria-label={tr('flow.addBlock')}>
          <header>
            <h2>{tr('flow.addBlock')}</h2>
            <button
              type="button"
              className="icon"
              aria-label={tr('common.close')}
              onClick={() => setPalette(false)}
            >
              <Icon name="close" size={18} />
            </button>
          </header>
          <BlockList draggable onPick={(t) => place(t)} />
        </section>
      )}

      {picked.length > 1 && canManage && (
        <div className="fe-card fe-bar fe-many" role="toolbar" aria-label={tr('flow.selection')}>
          <span>{tr('flow.nSelected', { n: picked.length })}</span>
          <Sep />
          {button('flow-duplicate', 'copy', () => duplicate(picked))}
          {button('flow-remove', 'trash', () => remove(picked))}
        </div>
      )}

      <div className="fe-card fe-bar fe-tools" role="toolbar" aria-label={tr('flow.flowBoard')}>
        {canManage && (
          <Tip label={addLabel} shortcut="flow-add">
            <button
              type="button"
              className="fe-add"
              aria-label={addLabel}
              aria-keyshortcuts={ariaKeys('flow-add')}
              aria-expanded={palette}
              onClick={togglePalette}
            >
              <Icon name="plus" size={18} />
              <span className="fe-word">{addLabel}</span>
            </button>
          </Tip>
        )}
        {canManage && <Sep />}
        {!sheet && (
          <>
            {button('flow-select', 'cursor', () => setTool('select'), {
              pressed: tool !== 'hand',
            })}
            {button('flow-hand', 'hand', () => setTool('hand'), { pressed: tool === 'hand' })}
            <Sep />
            <span className="fe-group fe-less">
              {button('flow-zoom-out', 'minus', () => zoomBy(1 / 1.2))}
              <Menu label={tr('flow.zoom')} className="fe-zoom" icon={<ZoomNow />} items={zooms} />
              {button('flow-zoom-in', 'plus', () => zoomBy(1.2))}
              <Sep />
            </span>
          </>
        )}
        {canManage && (
          <>
            {button('flow-undo', 'undo', onUndo, { disabled: !canUndo })}
            {button('flow-redo', 'redo', onRedo, { disabled: !canRedo })}
            {!sheet && tidyButton}
            <Sep />
          </>
        )}
        {sheet ? (
          <>
            {button('flow-fit', 'fit', () => fit())}
            <Menu
              label={tr('flow.moreTools')}
              items={[
                { id: 'in', label: label['flow-zoom-in'], onSelect: () => zoomBy(1.2) },
                { id: 'out', label: label['flow-zoom-out'], onSelect: () => zoomBy(1 / 1.2) },
                ...zooms.filter((z) => z.id !== 'fit').map(({ hint: _keys, ...z }) => z),
                ...(canManage ? [{ id: 'tidy', label: tr('flow.tidyUp'), onSelect: tidy }] : []),
                {
                  id: 'hand',
                  label: label['flow-hand'],
                  checked: tool === 'hand',
                  onSelect: () => setTool(tool === 'hand' ? 'select' : 'hand'),
                },
                { id: 'keys', label: label['flow-help'], onSelect: () => setKeys(true) },
              ]}
            />
          </>
        ) : (
          <span className="fe-group">
            {button('flow-minimap', 'map', () => setMap(map === 'on' ? 'off' : 'on'), {
              pressed: map === 'on',
            })}
            {button('flow-help', 'keyboard', () => setKeys(true))}
          </span>
        )}
      </div>

      <SidePanel
        open={panel !== null}
        onClose={() => onPanel(null)}
        title={title}
        fill={panel?.kind === 'test'}
        actions={
          panel?.kind === 'step' &&
          step &&
          canManage && (
            <MoreMenu
              name={title}
              items={[
                {
                  id: 'duplicate',
                  label: label['flow-duplicate'],
                  icon: <Icon name="copy" size={16} />,
                  onSelect: () => duplicate([panel.id]),
                },
                {
                  id: 'remove',
                  label: label['flow-remove'],
                  danger: true,
                  onSelect: () => remove([panel.id]),
                },
              ]}
            />
          )
        }
      >
        {panel?.kind === 'step' && (step as Step | undefined) && renderStep(panel.id)}
        {panel?.kind === 'trigger' && trigger}
        <div hidden={panel?.kind !== 'test'} className="cv-tester">
          {tester}
        </div>
      </SidePanel>

      {palette && sheet && (
        <Modal label={tr('flow.addBlock')} title={tr('flow.addBlock')} onClose={togglePalette}>
          <BlockList
            onPick={(t) => {
              setPalette(false);
              place(t);
            }}
          />
        </Modal>
      )}
      {picking && (
        <BlockPicker
          at={picking.at}
          only={picking.between ? (t) => goesOn(tr, t) : undefined}
          onPick={placePicked}
          onClose={() => setPicking(null)}
        />
      )}
      {asked && (
        <ContextMenu
          label={askedLabel(asked)}
          at={asked.at}
          items={askedItems(asked.on, asked.point)}
          onClose={() => setAsked(null)}
        />
      )}
      {keys && <ShortcutsDialog scope="editor" onClose={() => setKeys(false)} />}
    </div>
  );
}

/** Alone, so a move of the canvas draws only this again. */
function ZoomNow() {
  const { zoom } = useViewport();
  return <span className="fe-zoom-now">{Math.round(zoom * 100)}%</span>;
}
