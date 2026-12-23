/** The api's `GET /admin/version` (107-version-notice): the rules of what is newer are there. */
export interface VersionInfo {
  current: string | null;
  latest: VersionLink | null;
  /** There is a version newer than the installed one. */
  update: boolean;
  upToDate: boolean;
  /** GitHub answered the last time it was asked. */
  checked: boolean;
  /** Versions after the installed one to read about before updating. */
  breaking: VersionLink[];
  guideUrl: string;
}

export interface VersionLink {
  tag: string;
  url: string;
}

/** Nothing could be read. */
export const UNKNOWN_VERSION: VersionInfo = {
  current: null,
  latest: null,
  update: false,
  upToDate: false,
  checked: false,
  breaking: [],
  guideUrl: '',
};

export type LinePart = 'installed' | 'upToDate' | 'latest' | 'failed' | 'notes';

/** What the quiet line of Platform says, in order; with an update the notice takes its place. */
export function lineParts(v: VersionInfo): LinePart[] {
  if (v.update) return [];
  return [
    ...(v.current ? (['installed'] as const) : []),
    ...(v.upToDate ? (['upToDate', 'notes'] as const) : v.latest ? (['latest'] as const) : []),
    ...(v.checked ? [] : (['failed'] as const)),
  ];
}
