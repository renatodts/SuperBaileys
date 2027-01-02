// White-label (06-white-label). Pure, so the tests reach them.
import type { Translate } from './i18n';
import type { Me } from './types';

export interface Brand {
  /** The workspace whose brand it is, or null when it is the default one (118-workspaces-only). */
  workspaceId: string | null;
  appName: string;
  color: string;
  logoUrl: string | null;
  pinned: boolean;
  /** The branding of SuperBaileys itself (135-powered-by); off while the api did not say it is on. */
  poweredBy: boolean;
}

export const DEFAULT_BRAND: Brand = {
  workspaceId: null,
  appName: 'SuperBaileys',
  color: '#12805c',
  logoUrl: null,
  pinned: false,
  poweredBy: false,
};

const HEX = /^#[0-9a-f]{6}$/i;

/** Accepts only a well-formed brand; anything else is the default (criterion 21). */
export function brandOrDefault(raw: unknown): Brand {
  if (!raw || typeof raw !== 'object') return DEFAULT_BRAND;
  const r = raw as Partial<Brand>;
  return {
    workspaceId: typeof r.workspaceId === 'string' ? r.workspaceId : null,
    appName: typeof r.appName === 'string' && r.appName.trim() ? r.appName : DEFAULT_BRAND.appName,
    color: typeof r.color === 'string' && HEX.test(r.color) ? r.color : DEFAULT_BRAND.color,
    logoUrl:
      typeof r.logoUrl === 'string' && r.logoUrl.startsWith('/api/branding/logo/')
        ? r.logoUrl
        : null,
    pinned: r.pinned === true,
    poweredBy: r.poweredBy === true,
  };
}

/** `--brand-weak`: the colour mixed 12 % into white (criterion 5). */
export function weakColor(hex: string): string {
  const n = Number.parseInt(hex.slice(1), 16);
  const mix = (c: number) => Math.round(255 - (255 - c) * 0.12);
  const parts = [(n >> 16) & 255, (n >> 8) & 255, n & 255].map(mix);
  return `#${parts.map((p) => p.toString(16).padStart(2, '0')).join('')}`;
}

/** CSS variables of a brand, for a `style` attribute. */
export const brandVars = (b: Brand) =>
  ({ '--brand': b.color, '--brand-weak': weakColor(b.color) }) as Record<string, string>;

/** The same link on a workspace's own domain (criteria 20, 24), or null. */
export function domainLink(domain: string | null | undefined, url: string): string | null {
  if (!domain) return null;
  try {
    const u = new URL(url);
    if (u.hostname === domain) return null;
    return `https://${domain}${u.pathname}`;
  } catch {
    return null;
  }
}

export const domainLinkLabel = (tr: Translate) => tr('shell.onTheCustomDomainOnceDns');

/**
 * A page that opens on a workspace has none to read for a person in none, and must say so instead of
 * loading for ever.
 */
export const lacksWorkspace = (me: Pick<Me, 'workspaces'>) => me.workspaces.length === 0;

/** Conversations and Numbers only for someone who can work in a workspace (criterion 26). */
export const canWork = (me: Pick<Me, 'workspaces'>) => me.workspaces.length > 0;
