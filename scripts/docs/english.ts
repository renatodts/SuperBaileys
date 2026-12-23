/**
 * The repository is in English (AD-041, 95-english-terms criterion 13): finds Portuguese in what
 * people read of it, the comments, the test names and the markdown. Strings are not read, because
 * the product speaks Portuguese (AD-084), and neither is anything between backticks, which holds
 * the product's own tokens, like `{{nome}}`.
 */
import ts from 'typescript';

/** Names and English words that keep their accents. */
const NAMES = /São Paulo|Florianópolis|Müller|José|João|café|naïve/g;

/**
 * Portuguese words that are no English word, no name and no term of the code. A word found in good
 * English comes off the list: it is here to catch habits, not to know the language.
 */
const WORDS = new Set(
  `aguardando ainda ajuda algum alguma alterar ambiente antes apagar aparece aplicar aqui
  arquivo arquivos assumir atender atendente atendentes atendimento atualizar aviso avisos baixar
  busca buscar cada cancelar carregar chave cidade cliente clientes comprar conexao conferir
  configurar consulta contato contatos conversa conversas criar dados deixar depois desfazer desligar
  detalhes documento documentos editar empresa empresas endereco entrar enviar envio equipe erro
  erros escolha escolher escrever escreveu etapa etapas etiqueta etiquetas excluir falhou fechar
  ferramenta ferramentas fila filas filtros fluxo fluxos funil funis gatilho grupo grupos hoje
  horas idioma instrucoes isso limpar loja lojas mensagem mensagens mesmo minutos motivo mudar muito
  nada nao nenhum nenhuma novas novos numero numeros ontem organizar pagamento pagina
  paginas painel passo passos pedido pedidos pergunta perguntas pessoa pessoas pode preco precos
  precisa preencher primeiro produto produtos proximo quando quem receber relatorio relatorios
  remetente renomear responde responder resposta respostas resumo sair salvar salvo segundos sempre
  senha senhas tela telas telefone telefones testar texto textos todas trocar usar usuario
  usuarios valores vamos venda vendas vender verificar voltar`.split(/\s+/),
);

/** The Portuguese words of a line, in order. */
export function portuguese(text: string): string[] {
  const read = text
    .replace(/`[^`]*`/g, '')
    .replace(/https?:\/\/\S+/g, '')
    .replace(NAMES, '');
  // a word joined to others by `.`, `/`, `_`, `@` or `-` is a file, an address or an identifier
  return (read.match(/[\p{L}\p{N}_.@/-]+/gu) ?? [])
    .map((w) => w.replace(/^[./-]+|[./-]+$/g, ''))
    .filter((w) => /[À-ÖØ-öø-ÿ]/.test(w) || WORDS.has(w.toLowerCase()));
}

/** A code span may cross one line break. */
const withoutSpans = (text: string): string =>
  text.replace(/`[^`\n]*(?:\n[^`\n]*)?`/g, (span) => span.replace(/[^\n]/g, ''));

const report = (file: string, text: string, first: number): string[] =>
  withoutSpans(text)
    .split('\n')
    .flatMap((line, i) => {
      const found = portuguese(line);
      return found.length > 0 ? [`${file}:${first + i}: ${found.join(', ')}`] : [];
    });

const TEST_NAME = /^(?:it|test|describe)$/;

/** `it`, `it.each(...)`, `test.describe`: the name the chain starts with. */
function rootName(e: ts.Expression): string {
  if (ts.isIdentifier(e)) return e.text;
  if (ts.isPropertyAccessExpression(e) || ts.isCallExpression(e)) return rootName(e.expression);
  return ts.isTaggedTemplateExpression(e) ? rootName(e.tag) : '';
}

/** The written parts of a test name: a string, a template's pieces, each side of a `+`. */
function texts(e: ts.Expression): ts.Node[] {
  if (ts.isStringLiteralLike(e)) return [e];
  if (ts.isTemplateExpression(e)) return [e.head, ...e.templateSpans.map((s) => s.literal)];
  return ts.isBinaryExpression(e) ? [...texts(e.left), ...texts(e.right)] : [];
}

/** Comments and test names of a TypeScript or JavaScript file. */
export function checkCode(file: string, src: string): string[] {
  // most files have no such word anywhere: they are not parsed
  if (portuguese(src.replace(/`/g, ' ')).length === 0) return [];
  const sf = ts.createSourceFile(
    file,
    src,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found = new Map<number, string[]>();
  const add = (pos: number, text: string) => {
    if (found.has(pos)) return;
    const first = sf.getLineAndCharacterOfPosition(pos).line + 1;
    found.set(pos, report(file, text, first));
  };
  // `//` inside an element is text of the page
  const page: ts.Node[] = [];
  const comment = ({ pos, end }: ts.CommentRange) => {
    if (!page.some((t) => t.pos <= pos && pos < t.end)) add(pos, src.slice(pos, end));
  };
  const visit = (n: ts.Node) => {
    const children = n.getChildren(sf);
    if (ts.isJsxElement(n) || ts.isJsxFragment(n)) page.push(...n.children.filter(ts.isJsxText));
    if (n.kind !== ts.SyntaxKind.JsxText) {
      for (const c of ts.getLeadingCommentRanges(src, n.getFullStart()) ?? []) comment(c);
      for (const c of ts.getTrailingCommentRanges(src, n.getEnd()) ?? []) comment(c);
    }
    const [name] = ts.isCallExpression(n) ? n.arguments : [];
    if (name && ts.isCallExpression(n) && TEST_NAME.test(rootName(n.expression))) {
      for (const t of texts(name))
        add(t.getStart(sf), t.getText(sf).replace(/^[`}]|(?:`|\$\{)$/g, ''));
    }
    for (const child of children) visit(child);
  };
  visit(sf);
  return [...found.entries()].sort(([a], [b]) => a - b).flatMap(([, errors]) => errors);
}

/** Every line of a markdown file outside its fenced blocks. */
export const checkMarkdown = (file: string, withoutFences: string): string[] =>
  report(file, withoutFences, 1);

/** Comments of CSS. */
export const checkCss = (file: string, src: string): string[] =>
  [...src.matchAll(/\/\*[\s\S]*?\*\//g)].flatMap((m) =>
    report(file, m[0], src.slice(0, m.index).split('\n').length),
  );

/** Comments of YAML, shell and Dockerfiles: from a `#` that starts a line or follows a space. */
export const checkHash = (file: string, src: string): string[] =>
  src.split('\n').flatMap((line, i) => {
    const at = /(?:^|\s)#/.exec(line);
    return at ? report(file, line.slice(at.index), i + 1) : [];
  });
