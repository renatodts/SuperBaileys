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
  usedFor: 'Usada nos valores das vendas, da loja e dos bots.',
  zero: '0,00',
  tooHigh: 'Valor muito alto. Confira os números.',
  saved: 'Moeda salva.',
  couldntLoad: 'Não foi possível carregar a moeda.',
  change: 'Trocar moeda',
  changeAsk:
    'Trocar a moeda de {from} para {to}? Os valores já salvos mantêm os números e não são convertidos. Confira os valores escritos nos seus bots.',
  storeOn:
    'Para trocar a moeda, antes desligue a loja online de cada workspace, em Configurações › Vendas › Loja.',
  whoChanged: '{who} mudou a moeda de {from} para {to}',
};
