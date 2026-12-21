import { expect, type Page, test } from '@playwright/test';
import { E2E_EMAIL, E2E_PASSWORD } from '../fixtures.js';

// 33-bot-fixes-reports in the browser (criteria 18-21): an admin opens Bots › Relatórios, reads
// the runs per flow, opens the end reasons, groups by final flow, tries a refused period and an
// empty company. The seed holds eight ended runs of "Triagem" and "Vendas" from yesterday.

const CSRF = { 'x-sb-csrf': '1' };

async function login(page: Page) {
  const res = await page.request.post('/api/auth/login', {
    headers: CSRF,
    data: { email: E2E_EMAIL, password: E2E_PASSWORD },
  });
  expect(res.status()).toBe(200);
}

async function noSideScroll(page: Page) {
  const wide = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(wide).toBeLessThanOrEqual(1);
}

test('an admin reads the bot report per flow and period (criteria 18-21)', async ({
  page,
}, info) => {
  await login(page);
  await page.goto('/bots');
  await page
    .getByRole('navigation', { name: 'Bots' })
    .getByRole('link', { name: 'Relatórios' })
    .click();
  await expect(page).toHaveURL(/\/bots\/reports$/);
  await page.getByLabel('Empresa').selectOption({ label: 'Romantize' });

  const table = page.getByRole('table', { name: 'Execuções por fluxo' });
  const triagem = table.getByRole('row', { name: /Triagem/ });
  await expect(triagem).toContainText('7');
  await expect(triagem.getByRole('cell').nth(1)).toHaveText(/3/); // Concluídas
  await expect(triagem).toContainText('43%');
  await expect(table.getByRole('row', { name: /Total/ })).toContainText('8');
  await expect(page.getByText(/Romantize: \d\d\/\d\d\/\d{4} a \d\d\/\d\d\/\d{4}/)).toBeVisible();
  await noSideScroll(page);
  if (process.env.E2E_SHOTS) {
    await page.screenshot({
      path: `${process.env.E2E_SHOTS}/reports-${info.project.name}.png`,
      fullPage: true,
    });
  }

  // the end reasons of a row (criterion 20)
  await triagem.getByRole('button', { name: 'Ver motivos' }).click();
  const reasons = page.getByRole('list', { name: 'Motivos de encerramento: Triagem' });
  await expect(reasons).toContainText('encerrou o atendimento');
  await expect(reasons).toContainText('cliente pediu atendente');
  await page.getByRole('button', { name: 'Ocultar motivos' }).click();
  await expect(reasons).toHaveCount(0);

  // the final flow gets the bridged run (criterion 14a, 19)
  await page.getByLabel('Agrupar por').selectOption({ label: 'Fluxo final' });
  await expect(table.getByRole('row', { name: /Vendas/ })).toContainText('50%');
  await expect(table.getByRole('row', { name: /Triagem/ })).toContainText('6');

  // a refused custom period keeps the last report (criterion 19)
  await page.getByLabel('Período').selectOption('custom');
  // in a custom period the grouping still reloads the report (review F2)
  await page.getByLabel('Agrupar por').selectOption({ label: 'Fluxo de entrada' });
  await expect(table.getByRole('row', { name: /Triagem/ })).toContainText('43%');
  await page.getByLabel('De', { exact: true }).fill('2026-12-10');
  await page.getByLabel('Até', { exact: true }).fill('2026-12-01');
  await page.getByRole('button', { name: 'Aplicar' }).click();
  await expect(page.locator('p.error[role="alert"]')).toHaveText(/Período inválido/);
  await expect(table.getByRole('row', { name: /Vendas/ })).toBeVisible();

  // 30 days again, then a company with no runs (criterion 21)
  await page.getByLabel('Período').selectOption('30');
  await expect(page.locator('p.error[role="alert"]')).toHaveCount(0);
  await page.getByLabel('Empresa').selectOption({ label: 'Outra Empresa' });
  await expect(page.getByText('Nenhuma execução de bot neste período.')).toBeVisible();
  await noSideScroll(page);
});

test('an admin sets "Voltar a atender depois de" in the agent editor (criterion 12)', async ({
  page,
}, info) => {
  await login(page);
  const list = await page.request.get('/api/bot-agents');
  const companyId = ((await list.json()) as { company: { id: string } }).company.id;
  const created = await page.request.post('/api/bot-agents', {
    headers: CSRF,
    data: { companyId, name: `Janela ${info.project.name}` },
  });
  expect(created.status()).toBe(201);
  const { id } = (await created.json()) as { id: string };
  await page.goto(`/bots/${id}`);
  const field = page.getByLabel('Voltar a atender depois de (horas)');
  await expect(field).toHaveValue('12');
  await field.fill('0');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.locator('p.error[role="alert"]')).toHaveText(
    'Informe de 1 a 168 horas, em número inteiro.',
  );
  await expect(field).toHaveValue('0');
  await field.fill('6');
  await page.getByRole('button', { name: 'Salvar', exact: true }).click();
  await expect(page.getByText('Salvo.', { exact: true })).toBeVisible();
  const saved = await page.request.get(`/api/bot-agents/${id}`);
  expect(((await saved.json()) as { reentryHours: number }).reentryHours).toBe(6);
});
