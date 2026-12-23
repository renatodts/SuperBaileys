import { describe, expect, it } from 'vitest';
import { chooseTools, resolveTools } from '../src/index.js';

const defaults = new Set(['date_time', 'calculator', 'read_contact']);
const none = { tools: [], toolsOff: [] };

describe('tools that follow the global default (96-global-tool-defaults)', () => {
  it('follow it until the agent forces them on or off (1)', () => {
    expect(resolveTools(none, defaults)).toEqual(['read_contact', 'date_time', 'calculator']);
    expect(resolveTools({ tools: ['read_page'], toolsOff: ['calculator'] }, defaults)).toEqual([
      'read_contact',
      'date_time',
      'read_page',
    ]);
  });

  it('are forced only where the wanted value changes (6)', () => {
    const stored = { tools: ['calculator'], toolsOff: ['date_time'] };
    // nothing changes: the forced ones stay forced, the others keep following
    expect(chooseTools(resolveTools(stored, defaults), stored, defaults)).toEqual(stored);
    // date_time comes back to the default's value and follows it; read_page is forced on
    expect(chooseTools(['read_contact', 'date_time', 'read_page'], stored, defaults)).toEqual({
      tools: ['read_page'],
      toolsOff: ['calculator'],
    });
  });
});
