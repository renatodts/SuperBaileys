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
  uploadKindOf,
  VIEWS,
} from '../lib/format';

describe('panel wording (03-inbox)', () => {
  it('history lines (criterion 28)', () => {
    expect(eventText({ event: 'take', actorName: 'Ana' })).toBe('Ana assumiu a conversa');
    expect(eventText({ event: 'transfer', actorName: 'Ana', targetName: 'Bruno' })).toBe(
      'Ana transferiu para Bruno',
    );
    expect(eventText({ event: 'release', actorName: 'Ana' })).toBe('Ana devolveu para a fila');
    // 60-contact-merge criterion 11
    expect(eventText({ event: 'join', actorName: 'Ana' })).toBe(
      'Ana juntou outra conversa deste cliente',
    );
    expect(eventText({ event: 'join', actorName: 'Ana', targetName: 'Bia' })).toBe(
      'Ana juntou outra conversa deste cliente, que estava com Bia',
    );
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
    expect(VIEWS.map((v) => v.label)).toEqual([
      'Minhas',
      'Aguardando',
      'Todas',
      'Resolvidas',
      'Grupos',
    ]);
    expect(numberStatusLabel('connected')).toBe('Conectado');
    expect(numberStatusLabel('logged_out')).toBe('Deslogado');
    expect(errorText('already_owned', 'Fulano')).toBe('Fulano já está atendendo esta conversa.');
    expect(contactLabel({ name: null, phone: '5511999990000' })).toBe('+5511999990000');
  });
});

describe('media wording (04-inbox-media)', () => {
  it('file sizes (criterion 14)', () => {
    expect(fileSize(900)).toBe('900 B');
    expect(fileSize(820 * 1024)).toBe('820 KB');
    expect(fileSize(1.2 * 1024 * 1024)).toBe('1,2 MB');
  });

  it('what a bubble says while the file is not there (criterion 8)', () => {
    expect(mediaStateText({ status: 'pending' })).toBe('Baixando mídia…');
    expect(mediaStateText({ status: 'failed' })).toBe('Mídia indisponível – veja no celular');
    expect(mediaStateText({ status: 'unavailable' })).toBe('Mídia indisponível – veja no celular');
    expect(mediaStateText({ status: 'too_large' })).toBe(
      'Mídia indisponível – arquivo grande demais, veja no celular',
    );
    expect(mediaStateText({ status: 'stored', url: '/api/messages/1/media' })).toBeNull();
    expect(mediaStateText(null)).toBeNull();
  });

  it('the button of a file that can be asked for, with the hint only after a failure (59: 4)', () => {
    expect(mediaFetchText({ status: 'unavailable', canFetch: true })).toEqual({
      button: 'Baixar',
      hint: null,
    });
    expect(mediaFetchText({ status: 'on_demand', canFetch: true })?.hint).toBeNull();
    const failed = mediaFetchText({ status: 'failed', canFetch: true });
    expect(failed?.button).toBe('Tentar de novo');
    expect(failed?.hint).toMatch(/celular/);
    expect(mediaFetchText({ status: 'failed', canFetch: false })).toBeNull();
    expect(mediaFetchText(null)).toBeNull();
  });

  it('which kind a picked file is sent as (criterion 15)', () => {
    expect(uploadKindOf('image/png')).toBe('image');
    expect(uploadKindOf('image/gif')).toBe('document');
    expect(uploadKindOf('audio/mpeg')).toBe('audio');
    expect(uploadKindOf('application/pdf')).toBe('document');
    expect(uploadKindOf('')).toBe('document');
  });

  it('upload errors', () => {
    expect(errorText('too_large')).toBe('Arquivo acima de 16 MB');
    expect(errorText('unsupported_audio')).toMatch(/áudio/);
  });
});
