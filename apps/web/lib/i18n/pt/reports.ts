import type { reports as en } from '../en/reports';

export const reports: Record<keyof typeof en, string> = {
  invalidPeriodUseStartAndEnd:
    'Período inválido: use datas de início e fim, com no máximo 366 dias.',
  onlyCompanyAdminsSeeTheReports: 'Só administradores da empresa veem os relatórios.',
  couldntLoadTheReportTryAgain: 'Não foi possível carregar o relatório. Tente de novo.',
  total: 'Total',
  hideReasons: 'Ocultar motivos',
  seeReasons: 'Ver motivos',
  completed: '% concluídas',
  reportFilters: 'Filtros do relatório',
  refresh: 'Atualizar',
  runsPerFlow: 'Execuções por fluxo',
  reasonsForEndingValue: 'Motivos de encerramento: {value}',
  deleted: 'excluído',
  howManyConversationsEachFlowAnswered:
    'Quantas conversas cada fluxo atendeu, concluiu e passou para uma pessoa no período.',
  period: 'Período',
  last7Days: 'Últimos 7 dias',
  last30Days: 'Últimos 30 dias',
  last90Days: 'Últimos 90 dias',
  custom: 'Personalizado',
  from: 'De',
  to: 'Até',
  groupBy: 'Agrupar por',
  entryFlow: 'Fluxo de entrada',
  finalFlow: 'Fluxo final',
  companyDayToDay2: '{company}: {day} a {day2} (',
  noCompaniesToShow: 'Nenhuma empresa para mostrar.',
  couldntLoadTheReport: 'Não foi possível carregar o relatório.',
  noBotRunsInThisPeriod: 'Nenhuma execução de bot neste período.',
};
