// Skills of AI agents (18-ai-tools S3): the shapes of `/ai-skills` and `/admin/ai/skills`.

import type { Translate } from './i18n';
import { decimalMark } from './i18n/numbers';

export const SKILL_NAME_MAX = 60;
export const SKILL_WHEN_MAX = 300;
export const SKILL_CONTENT_MAX = 20_000;

export interface SkillItem {
  id: string;
  name: string;
  when: string;
  size: number;
  agents: number;
}

export interface SkillDetail extends SkillItem {
  content: string;
  updatedAt: string;
}

export interface SkillLists {
  skills: SkillItem[];
  /** `hidden` only for masters (35-mcp-servers criterion 25). */
  global: (Omit<SkillItem, 'agents'> & { hidden?: boolean })[];
  canHide: boolean;
}

export interface SkillDraft {
  name: string;
  when: string;
  content: string;
}

const errorTexts = (tr: Translate): Record<string, string> => ({
  name_taken: tr('skills.aSkillWithThisNameAlready'),
  limit_reached: tr('skills.limitOf100SkillsReached'),
  invalid_skill: tr('skills.fillInTheNameWhenTo'),
  forbidden: tr('common.youDontHavePermissionToDo'),
  not_found: tr('skills.skillNotFound'),
});

export const skillErrorText = (tr: Translate, code?: string) =>
  (code && errorTexts(tr)[code]) || tr('skills.theSkillCouldntBeSaved');

/** "Ela sai de N agentes." (criteria 22, 25). */
export function deleteQuestion(tr: Translate, name: string, agents: number) {
  return tr('skills.deleteTheSkillNameItIs', { name, agents });
}

export const sizeText = (tr: Translate, n: number) =>
  n < 1000
    ? tr('skills.nCharacters', { n })
    : tr('skills.replaceKCharacters', {
        replace: (n / 1000).toFixed(1).replace('.', decimalMark(tr.locale)),
      });
