import { describe, expect, it } from 'vitest';
import {
  contactLabel,
  errorText,
  eventText,
  kindLabel,
  numberStatusLabel,
  VIEWS,
} from '../lib/format';

describe('panel wording (03-inbox)', () => {
  it('history lines (criterion 28)', () => {
    expect(eventText({ event: 'take', actorName: 'Ana' })).toBe('Ana assumiu a conversa');
    expect(eventText({ event: 'transfer', actorName: 'Ana', targetName: 'Bruno' })).toBe(
      'Ana transferiu para Bruno',
    );
    expect(eventText({ event: 'release', actorName: 'Ana' })).toBe('Ana devolveu para a fila');
    expect(eventText({ event: 'resolve', actorName: 'Ana' })).toBe('Ana resolveu a conversa');
  });

  it('kind labels (criterion 15)', () => {
    expect(kindLabel({ kind: 'audio', media: { seconds: 12 } })).toBe('[Áudio 0:12]');
    expect(kindLabel({ kind: 'document', media: { fileName: 'contrato.pdf' } })).toBe(
      '[Documento] contrato.pdf',
    );
    expect(kindLabel({ kind: 'image', media: null })).toBe('[Imagem]');
    expect(kindLabel({ kind: 'sticker', media: null })).toBe('[Figurinha]');
    expect(kindLabel({ kind: 'contact', media: null })).toBe('[Mensagem não suportada]');
    expect(kindLabel({ kind: 'text', media: null })).toBeNull();
  });

  it('views, statuses and errors', () => {
    expect(VIEWS.map((v) => v.label)).toEqual(['Minhas', 'Aguardando', 'Todas', 'Resolvidas']);
    expect(numberStatusLabel('connected')).toBe('Conectado');
    expect(numberStatusLabel('logged_out')).toBe('Deslogado');
    expect(errorText('already_owned', 'Fulano')).toBe('Fulano já está atendendo esta conversa.');
    expect(contactLabel({ name: null, phone: '5511999990000' })).toBe('+5511999990000');
  });
});
