import type { currency as en } from '../en/currency';

export const currency: Record<keyof typeof en, string> = {
  BRL: 'Real',
  USD: 'Dólar americano',
  EUR: 'Euro',
  GBP: 'Libra esterlina',
  CAD: 'Dólar canadense',
  AUD: 'Dólar australiano',
  CHF: 'Franco suíço',
  MXN: 'Peso mexicano',
  ARS: 'Peso argentino',
  COP: 'Peso colombiano',
  PEN: 'Sol peruano',
  UYU: 'Peso uruguaio',
  currency: 'Moeda',
  zero: '0,00',
  tooHigh: 'Valor muito alto. Confira os números.',
  saved: 'Moeda salva.',
  couldntLoad: 'Não foi possível carregar a moeda.',
  change: 'Trocar moeda',
  changeAsk:
    'Trocar a moeda de {from} para {to}? Os valores já salvos mantêm os números e não são convertidos. Confira os valores escritos nos seus bots.',
  storeOn: 'Desligue a loja online para trocar a moeda.',
  storeNeedsReais: 'A loja online só funciona em reais. Troque a moeda da plataforma para ligar.',
  whoChanged: '{who} mudou a moeda de {from} para {to}',
};
