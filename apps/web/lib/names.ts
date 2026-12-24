/**
 * Says to the api that this page knows workspaces; without it the api answers as to a page of v0.1.0,
 * still open while an update runs (118-workspaces-only criterion 19).
 */
export const NAMES = { 'x-sb-names': '2' } as const;
