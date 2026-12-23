'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useRef } from 'react';
import type { ToolItem } from '../../../../lib/ai';
import { toolAbout, toolName, toolReason } from '../../../../lib/server-text';
import { useT } from '../../../i18n';

/**
 * A tool of the agent (AD-118). While it follows the global default it only says what that is, with
 * "Edit"; forced on or off, it is a switch with "Use default".
 */
export function ToolRow({
  tool,
  state,
  isMaster,
  onForce,
}: {
  tool: ToolItem;
  state: { on: boolean; follows: boolean };
  /** Masters get a link to where the agency hid the tool. */
  isMaster: boolean;
  /** `null` gives the tool back to the global default. */
  onForce: (on: boolean | null) => void;
}) {
  const tr = useT();
  const row = useRef<HTMLDivElement>(null);
  // the pressed button is gone: the focus goes to what took its place
  const pressed = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: runs when the row changes its form
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    (row.current?.querySelector<HTMLElement>('input, button') ?? row.current)?.focus();
  }, [state.follows]);
  const force = (on: boolean | null) => {
    pressed.current = true;
    onForce(on);
  };

  const name = toolName(tr, tool);
  const about = (
    <>
      {toolAbout(tr, tool)}
      {!tool.available && (
        <span className="tool-reason">
          {toolReason(tr, tool)}
          {tool.hidden && isMaster && (
            <>
              {' · '}
              <a href="/bots/tools">{tr('ai.showInDefaultTools')}</a>
            </>
          )}
        </span>
      )}
    </>
  );

  if (!state.follows)
    return (
      <div className="tool-line" ref={row}>
        <Switch
          className={`tool-row${tool.available ? '' : ' unavailable'}`}
          label={<b>{name}</b>}
          description={about}
          checked={state.on}
          disabled={!tool.available && !state.on}
          onChange={onForce}
        />
        <button
          type="button"
          className="quiet"
          aria-label={tr('ai.useDefaultName', { name })}
          onClick={() => force(null)}
        >
          {tr('ai.useDefault')}
        </button>
      </div>
    );

  const on = state.on && tool.available;
  return (
    <div className="tool-line" ref={row} tabIndex={-1}>
      <div className="tool-default">
        <span className="tool-default-head">
          <b>{name}</b>
          <span className={on ? 'badge' : 'badge neutral'}>
            {on ? tr('ai.enabled') : tr('ai.disabled')}
          </span>
        </span>
        <span className="ui-switch-desc">{about}</span>
        <span className="tool-reason">{tr('ai.usingTheGlobalDefault')}</span>
      </div>
      {tool.available && (
        <button
          type="button"
          className="quiet"
          aria-label={tr('ai.editName', { name })}
          onClick={() => force(state.on)}
        >
          {tr('common.edit')}
        </button>
      )}
    </div>
  );
}
