'use client';

import { Switch } from '@superbaileys/ui';
import { useEffect, useState } from 'react';
import { ApiError, api } from '../../../lib/client';
import { timeLabel } from '../../../lib/format';
import type { NumberItem } from '../../../lib/types';
import {
  callText,
  draftOfWebhook,
  newWebhookDraft,
  WEBHOOK_NAME_MAX,
  WEBHOOK_VARS_MAX,
  WEBHOOKS_PER_FLOW,
  type Webhook,
  type WebhookDraft,
  webhookAddress,
  webhookBody,
  webhookErrorText,
  webhookExample,
} from '../../../lib/webhooks';
import { ConfirmButton, ErrorLine, Modal } from '../../ui';
import { Icon } from '../../visual';

const errorOf = (err: unknown) =>
  webhookErrorText(
    err instanceof ApiError ? err.code : undefined,
    err instanceof ApiError ? err.body : {},
  );

type Made = Webhook & { secret: string };

/** "Webhooks" in the trigger block's panel (51-http-integrations criteria 21, 22, 31). */
export function Webhooks({
  agentId,
  companyId,
  items,
  onChanged,
}: {
  agentId: string;
  companyId: string;
  /** Null while loading; 'failed' when the list could not be read. */
  items: Webhook[] | null | 'failed';
  onChanged: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<{ current: Webhook | null } | null>(null);
  const [made, setMade] = useState<Made | null>(null);
  const [error, setError] = useState<string | null>(null);
  /** The company's WhatsApp numbers. */
  const [numbers, setNumbers] = useState<{ id: string; label: string }[] | null | 'failed'>(null);
  useEffect(() => {
    api<NumberItem[]>('/numbers').then(
      (all) => setNumbers(all.filter((n) => n.company.id === companyId)),
      () => setNumbers('failed'),
    );
  }, [companyId]);

  async function save(d: WebhookDraft) {
    const body = webhookBody(d);
    if (editing?.current) {
      await api(`/bot-webhooks/${editing.current.id}`, { method: 'PATCH', body });
    } else {
      setMade(await api<Made>(`/bot-agents/${agentId}/webhooks`, { method: 'POST', body }));
    }
    setEditing(null);
    await onChanged();
  }

  async function run(fn: () => Promise<void>) {
    setError(null);
    try {
      await fn();
    } catch (err) {
      setError(errorOf(err));
    }
    await onChanged();
  }

  const list = Array.isArray(items) ? items : [];
  const failed = items === 'failed' || numbers === 'failed';
  const ready = Array.isArray(items) && Array.isArray(numbers);
  return (
    <section className="webhooks" aria-label="Webhooks">
      <h3>Webhooks</h3>
      <p className="muted">
        Inicie este fluxo quando algo acontecer em outro sistema, como um pedido pago.
      </p>
      {failed && <p className="muted">Não foi possível carregar os webhooks.</p>}
      {!failed && !ready && <p className="muted">Carregando…</p>}
      {ready && list.length > 0 && (
        <ul className="mcp-list" aria-label="Webhooks do fluxo">
          {list.map((w) => (
            <li key={w.id} className="mcp-item">
              <strong>{w.name}</strong>
              <span className="muted">
                {w.number.label}
                {w.active ? '' : ' · Desligado'}
              </span>
              <div className="row-actions">
                <button type="button" onClick={() => setEditing({ current: w })}>
                  Editar
                </button>
                <ConfirmButton
                  label="Gerar novo endereço"
                  question="Gerar um novo endereço? O atual para de funcionar na hora."
                  onConfirm={() =>
                    run(async () => {
                      setMade(await api<Made>(`/bot-webhooks/${w.id}/rotate`, { method: 'POST' }));
                    })
                  }
                />
                <ConfirmButton
                  label="Excluir"
                  question={`Excluir o webhook "${w.name}"? O endereço para de funcionar na hora.`}
                  onConfirm={() =>
                    run(async () => {
                      await api(`/bot-webhooks/${w.id}`, { method: 'DELETE' });
                    })
                  }
                />
              </div>
              <details>
                <summary>Últimas chamadas</summary>
                {w.calls.length === 0 ? (
                  <p className="muted">Nenhuma chamada.</p>
                ) : (
                  <ul className="webhook-calls">
                    {w.calls.map((c) => (
                      <li key={c.id}>
                        <time dateTime={c.at}>{timeLabel(c.at)}</time> {callText(c)}
                      </li>
                    ))}
                  </ul>
                )}
              </details>
            </li>
          ))}
        </ul>
      )}
      <ErrorLine error={error} />
      {ready && list.length < WEBHOOKS_PER_FLOW && (
        <button type="button" onClick={() => setEditing({ current: null })}>
          <Icon name="plus" />
          Novo webhook
        </button>
      )}
      {editing && Array.isArray(numbers) && (
        <WebhookForm
          current={editing.current}
          numbers={numbers}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      )}
      {made && <Address made={made} onClose={() => setMade(null)} />}
    </section>
  );
}

function WebhookForm({
  current,
  numbers,
  onSave,
  onClose,
}: {
  current: Webhook | null;
  numbers: { id: string; label: string }[];
  onSave: (d: WebhookDraft) => Promise<void>;
  onClose: () => void;
}) {
  const [draft, setDraft] = useState(
    current ? draftOfWebhook(current) : newWebhookDraft(numbers[0]?.id ?? ''),
  );
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const set = (p: Partial<WebhookDraft>) => setDraft((d) => ({ ...d, ...p }));
  const setVar = (i: number, v: Partial<{ path: string; name: string }>) =>
    set({ vars: draft.vars.map((x, j) => (j === i ? { ...x, ...v } : x)) });
  const title = current ? 'Editar webhook' : 'Novo webhook';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave(draft);
    } catch (err) {
      setError(errorOf(err));
      setSaving(false);
    }
  }

  return (
    <Modal label={title} title={title} size="wide" onClose={onClose}>
      <form className="mcp-form" onSubmit={submit} aria-label={title}>
        <label>
          Nome
          <input
            value={draft.name}
            maxLength={WEBHOOK_NAME_MAX}
            placeholder="Ex.: Pedido pago"
            required
            onChange={(e) => set({ name: e.target.value })}
          />
        </label>
        <label>
          Número do WhatsApp
          <select
            value={draft.numberId}
            required
            onChange={(e) => set({ numberId: e.target.value })}
          >
            <option value="">Escolha um número</option>
            {numbers.map((n) => (
              <option key={n.id} value={n.id}>
                {n.label}
              </option>
            ))}
          </select>
        </label>
        <label>
          Campo do telefone
          <input
            value={draft.phonePath}
            maxLength={200}
            placeholder="cliente.telefone"
            required
            onChange={(e) => set({ phonePath: e.target.value })}
          />
          <span className="muted">Telefones de fora do Brasil vêm com + e o código do país.</span>
        </label>
        <label>
          Campo do nome (opcional)
          <input
            value={draft.namePath}
            maxLength={200}
            placeholder="cliente.nome"
            onChange={(e) => set({ namePath: e.target.value })}
          />
        </label>
        <fieldset className="mcp-headers">
          <legend>Variáveis (opcional)</legend>
          {draft.vars.map((v, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: rows have no id of their own
            <div className="mcp-header" key={i}>
              <input
                aria-label={`Campo recebido ${i + 1}`}
                value={v.path}
                maxLength={200}
                placeholder="pedido.numero"
                onChange={(e) => setVar(i, { path: e.target.value })}
              />
              <input
                aria-label={`Variável ${i + 1}`}
                value={v.name}
                maxLength={40}
                placeholder="numero"
                onChange={(e) => setVar(i, { name: e.target.value.toLowerCase() })}
              />
              <button
                type="button"
                aria-label={`Remover variável ${i + 1}`}
                onClick={() => set({ vars: draft.vars.filter((_, j) => j !== i) })}
              >
                <Icon name="close" />
              </button>
            </div>
          ))}
          {draft.vars.length < WEBHOOK_VARS_MAX && (
            <button
              type="button"
              onClick={() => set({ vars: [...draft.vars, { path: '', name: '' }] })}
            >
              <Icon name="plus" />
              Adicionar variável
            </button>
          )}
          <span className="muted">
            Informe o campo recebido e a variável para usar no fluxo, como {'{{numero}}'}.
          </span>
        </fieldset>
        <Switch
          label="Iniciar conversa com contatos novos"
          description="Use com pessoas que esperam sua mensagem."
          checked={draft.allowNew}
          onChange={(allowNew) => set({ allowNew })}
        />
        <Switch
          label="Conferir assinatura"
          description="Para sistemas que assinam o que enviam (HMAC SHA-256)."
          checked={draft.signed}
          onChange={(signed) => set({ signed })}
        />
        {draft.signed && (
          <>
            <label>
              Cabeçalho da assinatura
              <input
                value={draft.signHeader}
                maxLength={100}
                placeholder="X-Hub-Signature-256"
                required
                onChange={(e) => set({ signHeader: e.target.value })}
              />
            </label>
            <label>
              Segredo da assinatura
              <input
                type="password"
                autoComplete="new-password"
                value={draft.signSecret}
                maxLength={500}
                required={!current?.signHeader}
                onChange={(e) => set({ signSecret: e.target.value })}
              />
              {current?.signHeader && (
                <span className="muted">Deixe em branco para manter o atual.</span>
              )}
            </label>
          </>
        )}
        {current && (
          <Switch label="Ativo" checked={draft.active} onChange={(active) => set({ active })} />
        )}
        <ErrorLine error={error} />
        <div className="row-actions">
          <button type="submit" className="primary" disabled={saving}>
            {saving ? 'Salvando…' : 'Salvar'}
          </button>
          <button type="button" onClick={onClose}>
            Cancelar
          </button>
        </div>
      </form>
    </Modal>
  );
}

/** The address, once (criterion 22), and what the other system should send to it. */
function Address({ made, onClose }: { made: Made; onClose: () => void }) {
  const [copied, setCopied] = useState(false);
  const url = webhookAddress(window.location.origin, made.id, made.secret);
  return (
    <Modal label="Endereço do webhook" title="Endereço do webhook" size="wide" onClose={onClose}>
      <div className="once">
        <code>{url}</code>
        <p className="muted">Copie o endereço agora. Ele não será mostrado de novo.</p>
        <div className="row-actions">
          <button
            type="button"
            className="primary"
            onClick={() =>
              void navigator.clipboard.writeText(url).then(
                () => setCopied(true),
                () => setCopied(false),
              )
            }
          >
            {copied ? 'Copiado' : 'Copiar'}
          </button>
          <button type="button" onClick={onClose}>
            Fechar
          </button>
        </div>
      </div>
      <p>Configure o outro sistema para enviar um POST com este formato:</p>
      <pre className="webhook-example">{webhookExample(made)}</pre>
    </Modal>
  );
}
