import { describe, expect, it } from 'vitest';
import { firstStepsOf, stillToSee } from '../lib/onboarding';
import type { Me } from '../lib/types';

const none = { number: false, team: false, quickReply: false, flow: false, conversation: false };

describe('onboarding (95-ux-review 13, 14)', () => {
  it('shows nothing when the api does not say, and each part until it ended', () => {
    const prefs = { markReadOnWhatsApp: false };
    expect(stillToSee({}, 'tour')).toBe(false);
    expect(stillToSee({ preferences: prefs }, 'tour')).toBe(false);
    const me = { preferences: { ...prefs, onboarding: { tour: '2026-12-23T00:00:00Z' } } };
    expect(stillToSee(me, 'tour')).toBe(false);
    expect(stillToSee(me, 'steps')).toBe(true);
  });

  it('does not ask who works alone to invite a team', () => {
    const ids = (mode: 'personal' | 'workspaces') => firstStepsOf({ mode }, none).map((s) => s.id);
    expect(ids('personal')).not.toContain('team');
    expect(ids('workspaces')).toContain('team');
  });

  it('opens Devices where the person can add a number (130-devices-workspace)', () => {
    const at = (...roles: ('admin' | 'agent')[]) =>
      firstStepsOf(
        {
          mode: 'workspaces',
          workspaces: roles.map((role, i) => ({
            id: `w${i}`,
            name: role,
            role,
          })) as Me['workspaces'],
        },
        none,
      )[0]?.href;
    expect(at('agent', 'admin')).toBe('/numbers?workspace=w1');
    expect(at('admin', 'admin')).toBe('/numbers');
  });
});
