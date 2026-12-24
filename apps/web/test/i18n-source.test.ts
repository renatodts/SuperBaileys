import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { type MessageKey, messageOf } from '../lib/i18n';

// 65-i18n-web criterion 8: what a person reads in the panel comes from a catalog. This walks the
// source of the web app and of the shared components and fails on a text written in the code.

const WEB = join(__dirname, '..');
const UI = join(WEB, '../../packages/ui/src');

/** What a bot sends or a model reads, not the panel (criterion 9): the only accepted texts. */
const BOT_TEXT = new Set([
  'lib/builder.ts: (A pessoa aplicou a proposta. O catálogo já mostra o resultado.)',
  'lib/builder.ts: (A pessoa desfez a última aplicação. O catálogo já mostra o resultado.)',
]);

/** Names of products, headers and values of the code, the same in every language. */
const NAMES = new Set([
  ...['SuperBaileys', 'Tavily', 'SearXNG', 'MCP', 'SKILL.md', 'tavily', 'tvly-...', 'https://'],
  ...['X-Loja', 'X-Api-Key', 'X-Hub-Signature-256', 'Authorization', 'Bearer …', 'status'],
  ...['no', 'no-store', 'no-referrer', 'nome', 'record', 'sticker', 'string'],
]);

/** What the database holds: compared and sent, and shown through a function (criterion 9a). */
const STORED = new Set([
  'lib/server-text.ts: Não',
  'lib/server-text.ts: Sim',
  'lib/server-text.ts: Nome',
]);

/** A message key, or a name of the code such as `read_contact`. */
const isCode = (t: string) =>
  t.startsWith('https://') ||
  /^\w+(_\w+)+$/.test(t) ||
  (/^\w+\.\w+$/.test(t) && messageOf('en', t as MessageKey) !== t);

const PORTUGUESE =
  /[À-ÖØ-öø-ÿ]|(^|[^\p{L}])(e|da|das|do|dos|de|em|na|nas|no|nos|um|uma|para|com|sem|por|pela|pelo|que|se|seu|sua|ao|os|foi|ou|mais|este|esta|nenhum|nenhuma|contato|contatos|conversa|conversas|etiqueta|etiquetas|empresa|empresas|agente|agentes|fluxo|etapa|funil|equipe|salvar|cancelar|excluir|fechar|editar|enviar|remover|abrir|buscar|vazio|novo|nova|novos|novas|nome|valor|senha|campo|campos|sim|linha|linhas|grupo|grupos|vendas|criar)(?=$|[^\p{L}_])/iu;

const TEXT_ATTRIBUTE =
  /^(aria-label|aria-description|title|placeholder|label|description|alt|hint|empty|emptyLabel|question|confirm)$/;

/** A sentence, or a capitalised word followed by more words. */
const SENTENCE = /^\p{Lu}\p{L}*(['’]\p{L}+)?[ ,]+\p{L}/u;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const path = join(dir, e.name);
    if (e.isDirectory()) return path === join(WEB, 'lib/i18n') ? [] : sources(path);
    // the shared components' own English, replaced by the panel's catalogs
    if (path === join(UI, 'text.tsx')) return [];
    return /\.tsx?$/.test(e.name) ? [path] : [];
  });
}

function textsIn(path: string): string[] {
  const file = ts.createSourceFile(
    path,
    readFileSync(path, 'utf8'),
    ts.ScriptTarget.Latest,
    true,
    path.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const name = relative(WEB, path);
  const found: string[] = [];
  const add = (text: string) => {
    const t = text.trim();
    const at = `${name}: ${t}`;
    if (!NAMES.has(t) && !isCode(t) && !BOT_TEXT.has(at) && !STORED.has(at))
      found.push(`${name}: ${t}`);
  };
  /** The attribute a literal ends up in, through `a ? 'x' : 'y'` and the like. */
  const attributeOf = (node: ts.Node): string | null => {
    let p = node.parent;
    while (p && !ts.isJsxAttribute(p)) {
      if (ts.isCallExpression(p) || ts.isArrowFunction(p) || ts.isStatement(p)) return null;
      p = p.parent;
    }
    return p ? p.name.getText() : null;
  };
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isJsxText(node)) {
      if (/\p{L}/u.test(node.text.replace(/&\w+;/g, ''))) add(node.text);
    } else if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) {
      const text = ts.isTemplateExpression(node)
        ? [node.head.text, ...node.templateSpans.map((s) => s.literal.text)].join('…')
        : node.text;
      const attribute = attributeOf(node);
      if (/\p{L}/u.test(text)) {
        if (attribute && TEXT_ATTRIBUTE.test(attribute)) add(text);
        else if (attribute !== 'className' && attribute !== 'd') {
          if (PORTUGUESE.test(text) || SENTENCE.test(text)) add(text);
        }
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

describe('texts in the source (criterion 8)', () => {
  it('come from a catalog', () => {
    const files = [...sources(join(WEB, 'app')), ...sources(join(WEB, 'lib')), ...sources(UI)];
    expect(files.length).toBeGreaterThan(150);
    expect(files.flatMap(textsIn)).toEqual([]);
  });
});
