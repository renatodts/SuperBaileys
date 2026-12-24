// What the seed and the pictures of the demo workspace share (126-readme-screenshots).

export const DEMO_EMAIL = 'emma@example.com';
export const DEMO_SUPER_EMAIL = 'admin@example.com';
export const DEMO_PASSWORD = 'demo-password-123';

/** The ids the seed gives to `shots.ts`, by name. */
export interface Demo {
  workspaceId: string;
  departments: Record<string, string>;
  tags: Record<string, string>;
  flows: Record<string, string>;
  contacts: Record<string, string>;
  conversations: Record<string, string>;
  /** The stage where a deal is about to close. */
  lastStage: string;
  /** The conversation of the group. */
  group: string;
}

/** Where the demo store shows its photos; nothing answers there, `shots.ts` draws them. */
export const SHOP = 'https://shop.example.com';
