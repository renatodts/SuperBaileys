'use client';

import { type NodeChangeset, ReactFlow, ReactFlowProvider, useReactFlow } from '@xyflow/react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useT } from '../../i18n';
import { Tip } from '../../keys';
import { Icon } from '../../visual';
import {
  type ArrowEdge,
  type BlockNode,
  type DrawnFlow,
  edgeTypes,
  nodeTypes,
  useArrows,
  useBlocks,
} from './blocks';

// A flow drawn inside a page or a dialog, only to be read (49-flow-canvas criterion 12,
// 50-bot-builder criterion 13): the wheel scrolls the page and a drag moves the drawing. The page
// of a flow has its own board, in `board.tsx`.

const NOTHING = {};

export type FlowCanvasProps = Omit<DrawnFlow, 'canManage' | 'onFocus'> & {
  /** Pixels at each side the page covers with something else. */
  room?: { top?: number; left?: number; right?: number };
};

export function FlowCanvas(props: FlowCanvasProps) {
  return (
    <ReactFlowProvider>
      <Drawing {...props} />
    </ReactFlowProvider>
  );
}

function Drawing({ room, ...drawn }: FlowCanvasProps) {
  const tr = useT();
  const rf = useReactFlow();
  const wrap = useRef<HTMLDivElement>(null);
  const fit = {
    padding: {
      top: `${24 + (room?.top ?? 0)}px`,
      right: `${24 + (room?.right ?? 0)}px`,
      bottom: '24px',
      left: `${24 + (room?.left ?? 0)}px`,
    },
    maxZoom: 1,
  } as const;
  const fitNow = useRef(fit);
  fitNow.current = fit;
  /** Nobody moved the drawing yet: it keeps showing the whole flow when its size changes. */
  const untouched = useRef(true);
  useEffect(() => {
    const el = wrap.current;
    if (!el) return;
    let later: ReturnType<typeof setTimeout> | undefined;
    const seen = new ResizeObserver(() => {
      clearTimeout(later);
      // after xyflow read the new size
      later = setTimeout(() => {
        if (untouched.current && el.clientWidth > 0) void rf.fitView(fitNow.current);
      }, 60);
    });
    seen.observe(el);
    return () => {
      clearTimeout(later);
      seen.disconnect();
    };
  }, [rf]);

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
  const props: DrawnFlow = { ...drawn, canManage: false, onFocus: reveal };
  const base = useBlocks(props);
  const edges = useArrows(props, null, NOTHING);
  const [nodes, setNodes] = useState<BlockNode[]>(base);
  useEffect(() => {
    setNodes((prev) => {
      const old = new Map(prev.map((n) => [n.id, n.measured]));
      return base.map((n) => {
        const measured = old.get(n.id);
        return measured ? { ...n, measured } : n;
      });
    });
  }, [base]);
  const onNodesChange = useCallback((changes: NodeChangeset<BlockNode>) => {
    setNodes((ns) => changes.applyTo(ns));
  }, []);

  const tool = (label: string, icon: 'plus' | 'minus' | 'fit', act: () => void) => (
    <Tip label={label}>
      <button type="button" className="icon" aria-label={label} onClick={act}>
        <Icon name={icon} size={17} />
      </button>
    </Tip>
  );
  return (
    <div className="cv-embed">
      <div ref={wrap} className="cv-board">
        <ReactFlow<BlockNode, ArrowEdge>
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          onNodesChange={onNodesChange}
          onMoveStart={(e) => {
            // a move with no event is ours
            if (e) untouched.current = false;
          }}
          fitView
          fitViewOptions={fit}
          nodesDraggable={false}
          nodesConnectable={false}
          nodesFocusable={false}
          edgesFocusable={false}
          elementsSelectable={false}
          disableKeyboardA11y
          deleteKeyCode={null}
          selectionKeyCode={null}
          multiSelectionKeyCode={null}
          zoomActivationKeyCode={null}
          panActivationKeyCode={null}
          zoomOnScroll={false}
          zoomOnDoubleClick={false}
          preventScrolling={false}
          panOnDrag
          minZoom={0.1}
          maxZoom={2}
          proOptions={{ hideAttribution: true }}
        />
      </div>
      <div className="cv-toolbar" role="toolbar" aria-label={tr('flow.flowBoard')}>
        {tool(tr('flow.zoomOut'), 'minus', () => {
          untouched.current = false;
          void rf.zoomOut();
        })}
        {tool(tr('flow.zoomIn'), 'plus', () => {
          untouched.current = false;
          void rf.zoomIn();
        })}
        {tool(tr('flow.fitEverything'), 'fit', () => void rf.fitView(fitNow.current))}
      </div>
    </div>
  );
}
