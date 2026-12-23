'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useId, useRef } from 'react';
import type { ToolItem } from '../../../../lib/ai';
import { toolAbout, toolName, toolReason } from '../../../../lib/server-text';
import { useT } from '../../../i18n';

/**
 * A tool of the agent (AD-120), in three columns: what it is, its state and where that comes from, and
 * the action. While it follows the global default the state is only read, with "Edit"; forced on or
 * off, it is a switch with "Use default".
 */
export function ToolRow({
  tool,
  state,
  isMaster,
  companyOff,
  onForce,
}: {
  tool: ToolItem;
  state: { on: boolean; follows: boolean };
  /** Masters get a link to where the agency hid the tool. */
  isMaster: boolean;
  /** The company switched off what this tool does ("AI autofill"): it is on and does nothing. */
  companyOff: boolean;
  /** `null` gives the tool back to the global default. */
  onForce: (on: boolean | null) => void;
}) {
  const tr = useT();
  const aboutId = useId();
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
  const reason = !tool.available && (
    <>
      {toolReason(tr, tool)}
      {tool.hidden && isMaster && (
        <>
          {' · '}
          <a href="/bots/tools">{tr('ai.showInDefaultTools')}</a>
        </>
      )}
    </>
  );

  const on = state.on && tool.available;
  const stateText = on ? tr('ai.enabled') : tr('ai.disabled');
  return (
    <div className="tool-line" ref={row} tabIndex={-1}>
      <div className="tool-text">
        <b>{name}</b>
        <span className="ui-switch-desc" id={aboutId}>
          {toolAbout(tr, tool)}
        </span>
      </div>
      <div className="tool-state">
        {state.follows ? (
          <span className={on ? 'badge' : 'badge neutral'}>
            {tool.available ? stateText : tr('ai.unavailable')}
          </span>
        ) : (
          <Switch
            label={<span className="sr">{name}</span>}
            description={stateText}
            describedBy={aboutId}
            checked={state.on}
            disabled={!tool.available && !state.on}
            onChange={onForce}
          />
        )}
        <span className="tool-origin">
          {reason || (state.follows ? tr('ai.usingTheGlobalDefault') : tr('ai.setInThisAgent'))}
        </span>
        {companyOff && state.on && <span className="tool-origin warn">{tr('ai.noEffectNow')}</span>}
      </div>
      {state.follows ? (
        tool.available && (
          <button
            type="button"
            aria-label={tr('ai.editName', { name })}
            onClick={() => force(state.on)}
          >
            {tr('common.edit')}
          </button>
        )
      ) : (
        <button
          type="button"
          aria-label={tr('ai.useDefaultName', { name })}
          onClick={() => force(null)}
        >
          {tr('ai.useDefault')}
        </button>
      )}
    </div>
  );
}
