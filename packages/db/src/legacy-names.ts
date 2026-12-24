// The audit log keeps what v0.1.0 wrote, in the names it had for a workspace (118-workspaces-only
// criterion 19): the log takes no change, so its old rows are read in the new names. The version
// after renames the rows and deletes this file.

const DETAIL: Record<string, string> = {
  company: 'workspace',
  companyId: 'workspaceId',
  companyName: 'workspaceName',
};

/** An action as v0.1.0 may have written it too, for who looks for one. */
export const bothNames = (action: string): string[] => [
  action,
  action.replace(/^workspace\./, 'company.'),
];

/** A row of the log in this version's names. */
export function currentAudit<
  T extends { action: string; targetType: string; detail: Record<string, unknown> },
>(row: T): T {
  return {
    ...row,
    action: row.action.replace(/^company\./, 'workspace.'),
    targetType: row.targetType === 'company' ? 'workspace' : row.targetType,
    detail: Object.fromEntries(Object.entries(row.detail).map(([k, v]) => [DETAIL[k] ?? k, v])),
  };
}
