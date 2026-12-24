/**
 * Says to the api that this page knows workspaces and departments; without it the api answers as to a page of v0.1.0,
 * still open while an update runs (118-workspaces-only criterion 19, 124-departments criterion 6).
 */
export const NAMES = { 'x-sb-names': '3' } as const;
