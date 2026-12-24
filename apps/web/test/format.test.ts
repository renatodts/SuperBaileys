import { describe, expect, it } from 'vitest';
import {
  contactLabel,
  errorText,
  eventText,
  fileSize,
  kindLabel,
  mediaFetchText,
  mediaStateText,
  numberStatusLabel,
  views,
} from '../lib/format';
import { pt } from './tr';

describe('panel wording (03-inbox)', () => {
  it('history lines (criterion 28)', () => {
    expect(eventText(pt, { event: 'take', actorName: 'Ana' })).toBe('Ana assumiu a conversa');
    expect(eventText(pt, { event: 'transfer', actorName: 'Ana', targetName: 'Bruno' })).toBe(
      'Ana transferiu para Bruno',
    );
    expect(eventText(pt, { event: 'release', actorName: 'Ana' })).toBe(
      'Ana devolveu para Aguardando',
    );
    // 60-contact-merge criterion 11
    expect(eventText(pt, { event: 'join', actorName: 'Ana' })).toBe(
      'Ana juntou outra conversa deste cliente',
    );
    expect(eventText(pt, { event: 'join', actorName: 'Ana', targetName: 'Bia' })).toBe(
      'Ana juntou outra conversa deste cliente, que estava com Bia',
    );
    expect(eventText(pt, { event: 'resolve', actorName: 'Ana' })).toBe('Ana resolveu a conversa');
  });

  it('kind labels (criterion 15)', () => {
    expect(kindLabel(pt, { kind: 'audio', media: { seconds: 12 } })).toBe('[Áudio 0:12]');
    expect(kindLabel(pt, { kind: 'document', media: { fileName: 'contrato.pdf' } })).toBe(
      '[Documento] contrato.pdf',
    );
    expect(kindLabel(pt, { kind: 'image', media: null })).toBe('[Imagem]');
    expect(kindLabel(pt, { kind: 'sticker', media: null })).toBe('[Figurinha]');
    expect(kindLabel(pt, { kind: 'contact', media: null })).toBe('[Contato]');
    expect(kindLabel(pt, { kind: 'other', media: null })).toBe('[Mensagem não suportada]');
    expect(kindLabel(pt, { kind: 'text', media: null })).toBeNull();
  });

  it('views, statuses and errors', () => {
    expect(views(pt).map((v) => v.label)).toEqual([
      'Minhas',
      'Aguardando',
      'Todas',
      'Resolvidas',
      'Grupos',
    ]);
    expect(numberStatusLabel(pt, 'connected')).toBe('Conectado');
    expect(numberStatusLabel(pt, 'logged_out')).toBe('Deslogado');
    expect(errorText(pt, 'already_owned', 'Fulano')).toBe(
      'Fulano já está atendendo esta conversa.',
    );
    expect(contactLabel(pt, { name: null, phone: '5511999990000' })).toBe('+55 11 99999-0000');
  });
});

describe('media wording (04-inbox-media)', () => {
  it('file sizes (criterion 14)', () => {
    expect(fileSize(pt, 900)).toBe('900 B');
    expect(fileSize(pt, 820 * 1024)).toBe('820 KB');
    expect(fileSize(pt, 1.2 * 1024 * 1024)).toBe('1,2 MB');
  });

  it('what a bubble says while the file is not there (criterion 8)', () => {
    expect(mediaStateText(pt, { status: 'pending' })).toBe('Baixando mídia…');
    expect(mediaStateText(pt, { status: 'failed' })).toBe('Mídia indisponível – veja no celular');
    expect(mediaStateText(pt, { status: 'unavailable' })).toBe(
      'Mídia indisponível – veja no celular',
    );
    expect(mediaStateText(pt, { status: 'too_large' })).toBe(
      'Mídia indisponível – arquivo grande demais, veja no celular',
    );
    expect(mediaStateText(pt, { status: 'stored', url: '/api/messages/1/media' })).toBeNull();
    expect(mediaStateText(pt, null)).toBeNull();
  });

  it('the button of a file that can be asked for, with the hint only after a failure (59: 4)', () => {
    expect(mediaFetchText(pt, { status: 'unavailable', canFetch: true })).toEqual({
      button: 'Baixar',
      hint: null,
    });
    expect(mediaFetchText(pt, { status: 'on_demand', canFetch: true })?.hint).toBeNull();
    const failed = mediaFetchText(pt, { status: 'failed', canFetch: true });
    expect(failed?.button).toBe('Tentar de novo');
    expect(failed?.hint).toMatch(/celular/);
    expect(mediaFetchText(pt, { status: 'failed', canFetch: false })).toBeNull();
    expect(mediaFetchText(pt, null)).toBeNull();
  });

  it('upload errors', () => {
    expect(errorText(pt, 'too_large')).toBe('Arquivo acima de 16 MB');
    expect(errorText(pt, 'unsupported_audio')).toMatch(/áudio/);
  });
});
