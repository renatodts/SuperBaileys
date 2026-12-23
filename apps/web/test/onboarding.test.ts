import { describe, expect, it } from 'vitest';
import { firstStepsOf, stillToSee } from '../lib/onboarding';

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
    const ids = (mode: 'individual' | 'business') => firstStepsOf({ mode }, none).map((s) => s.id);
    expect(ids('individual')).not.toContain('team');
    expect(ids('business')).toContain('team');
  });
});
