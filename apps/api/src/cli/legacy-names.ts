/**
 * A command in the names of v0.1.0 (`company add`, `--company`) as this version's, and a notice to
 * print after it (118-workspaces-only criterion 19). The version after deletes this file.
 */
export function currentCommand(argv: string[]): { argv: string[]; notice: string | null } {
  const said = argv.map((arg, i) =>
    i === 0 && arg === 'company' ? 'workspace' : arg.replace(/^--company(?==|$)/, '--workspace'),
  );
  const old = said.some((arg, i) => arg !== argv[i]);
  return { argv: said, notice: old ? 'company is called workspace now: use that name' : null };
}
