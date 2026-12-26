// The journeys that matter most, driven the way a user drives them. All names,
// amounts and keys are invented. Each journey starts from an empty browser.
import { DRAFT_NAME } from './fake-model.mjs';

export function check(ok, message) {
  if (!ok) throw new Error(message);
}

async function until(read, want, what) {
  const deadline = Date.now() + 8000;
  let got;
  do {
    got = await read();
    if (got === want) return;
    await new Promise((r) => setTimeout(r, 100));
  } while (Date.now() < deadline);
  throw new Error(`${what}: expected ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
}

const button = (scope, name) => scope.getByRole('button', { name, exact: true });
// Dialogs nest, so take the innermost one that carries the title.
const dialog = (page, title) =>
  page.locator('dialog[open]').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).last();
const close = (box) => button(box, 'Close').first().click();

async function bring(page, id) {
  await page.locator(`#${id}`).evaluate((el) => el.scrollIntoView({ behavior: 'instant' }));
  // Sections fade in on first view; wait for that before looking or clicking.
  await until(() => page.locator(`#${id}`).evaluate((el) => getComputedStyle(el).opacity), '1', `#${id} shown`);
}

async function createGroup(page, members) {
  await bring(page, 'groups');
  await button(page, 'NEW GROUP').click();
  const box = dialog(page, 'New group');
  await box.getByLabel('Name').fill('Lantern Trip');
  await button(box, 'Create').click();
  await bring(page, 'expenses');
  for (const name of members) {
    await page.getByPlaceholder('Add member name').fill(name);
    await button(page, 'Add').click();
  }
}

async function addExpense(page, { what, amount, currency, rate, payer }) {
  await button(page, 'Add expense').click();
  const box = dialog(page, 'New expense');
  await box.getByLabel('Description').fill(what);
  await box.getByLabel('Amount').fill(amount);
  if (currency) {
    await box.getByLabel('Currency').selectOption(currency);
    await box.getByPlaceholder('0.0066').fill(rate);
  }
  await box.getByLabel('Paid by').selectOption({ label: payer });
  await button(box, 'Add expense').click();
  await box.waitFor({ state: 'hidden' });
}

async function firstVisit({ page, shot, phone, app }) {
  const title = page.getByRole('heading', { level: 1 });
  await title.waitFor();
  check(/split.*settle.*done/s.test(await title.innerText()), 'hero headline is missing');
  const background = await page.locator('body').evaluate((b) => getComputedStyle(b).backgroundColor);
  check(background !== 'rgba(0, 0, 0, 0)', 'page has no styles');
  await shot('1-home');

  if (!phone) {
    for (const name of ['GROUPS', 'EXPENSES', 'SETTLEMENT', 'HOME']) {
      await button(page.locator('nav'), name).click();
      const id = name.toLowerCase();
      await until(
        () => page.locator(`#${id}`).evaluate((el) => Math.abs(el.getBoundingClientRect().top) < 100),
        true,
        `nav ${name} scrolls to its section`,
      );
    }
  }

  await button(page, 'Open help').click();
  const help = dialog(page, 'How to use TWC');
  await help.waitFor();
  // It slides in; once there it sits against the right edge.
  await until(
    () => help.evaluate((el) => Math.round(document.documentElement.clientWidth - el.getBoundingClientRect().right)),
    0,
    'help panel distance from the right edge',
  );
  await shot('2-help');
  await close(help);

  await button(page, 'Open settings').click();
  const settings = dialog(page, 'Settings');
  for (const tab of ['models', 'policy', 'providers']) await button(settings, tab).click();
  await shot('3-settings');
  await close(settings);
  await settings.waitFor({ state: 'hidden' });

  // Inside another page's frame the app must not start.
  await page.setContent(`<iframe src="${app}"></iframe>`, { waitUntil: 'load' });
  const framed = page.frameLocator('iframe').locator('#root');
  await framed.waitFor({ state: 'attached' });
  await new Promise((r) => setTimeout(r, 500));
  check((await framed.innerHTML()) === '', 'the app started inside a frame');
  await page.goto(app);
}

async function splitATrip({ page, context, shot }) {
  await createGroup(page, ['Ari', 'Bo', 'Cy']);
  await addExpense(page, { what: 'Noodle dinner', amount: '90.00', payer: 'Ari' });
  await addExpense(page, { what: 'Train tickets', amount: '3000', currency: 'JPY', rate: '0.01', payer: 'Bo' });
  await shot('4-expenses');

  const summary = page.locator('#settlement pre');
  const tail = async () => (await summary.innerText()).split('Balances\n')[1];
  const expected = [
    '  Ari: +$50.00', '  Bo: -$10.00', '  Cy: -$40.00', '',
    'Transfers', '  Cy → Ari: $40.00', '  Bo → Ari: $10.00',
  ].join('\n');
  await bring(page, 'settlement');
  await until(tail, expected, 'balances and transfers');
  const rows = page.locator('#settlement li').filter({ hasText: '→' });
  const card = async () => (await rows.allInnerTexts()).map((t) => t.replace(/\s+/g, '')).join(' ');
  await until(card, 'Cy→Ari$40.00 Bo→Ari$10.00', 'transfers card');

  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await button(page, 'Copy to clipboard').click();
  await button(page, 'Copied').waitFor();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(copied === (await summary.textContent()), 'copied summary differs from the one shown');

  const section = page.locator('#settlement');
  await button(section, 'Edit').click();
  await section.getByLabel('Amount').first().fill('1');
  await section.getByText('Transfers do not balance.').waitFor();
  await button(section, 'Reset to auto').click();
  await section.getByText('Transfers do not balance.').waitFor({ state: 'hidden' });
  await until(tail, expected, 'transfers after reset');
  // The figures count up; wait for them to arrive before taking the picture.
  for (const figure of ['+$50.00', '-$10.00', '-$40.00', '$40.00', '$10.00']) {
    await section.locator('span').getByText(figure, { exact: true }).first().waitFor();
  }
  await shot('5-settlement');

  await page.reload();
  await bring(page, 'settlement');
  await until(tail, expected, 'data after a reload');
}

// A 1x1 PNG standing in for a receipt photo.
const RECEIPT = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

async function assistant({ page, shot, model }) {
  await createGroup(page, ['Ari', 'Bo']);
  await button(page, 'Open settings').click();
  const settings = dialog(page, 'Settings');
  await settings.getByLabel('Active provider').selectOption('local');
  await settings.getByLabel('Allow this provider').last().check();
  await settings.getByLabel('Base URL').fill(model.url);
  await settings.getByLabel('Model name').fill('invented-model');
  await settings.getByLabel('Supports vision').check();
  await button(settings, 'Save Local settings').click();
  await button(settings, 'Saved ✓').waitFor();
  await close(settings);

  const before = model.requests.length;
  await button(page, 'AI assistant').click();
  const chat = dialog(page, '✨ AI assistant');
  await chat.getByLabel('Chat message').fill('Ari paid 12 for snacks');
  await chat.locator('input[type=file]').setInputFiles({ name: 'receipt.png', mimeType: 'image/png', buffer: RECEIPT });
  await chat.getByAltText('Pending upload').waitFor();
  await button(chat, 'Send').click();

  const consent = dialog(page, 'Send images to Local?');
  await consent.waitFor();
  check(model.requests.length === before, 'image was sent before consent');
  await consent.getByRole('checkbox').check();
  await button(consent, 'Consent & send').click();

  await chat.getByText(DRAFT_NAME, { exact: true }).waitFor();
  await until(() => chat.getByLabel('Chat message').inputValue(), '', 'message box after sending');
  check((await chat.getByAltText('Pending upload').count()) === 0, 'sent image is still waiting to be sent');
  await shot('6-draft');
  const sent = model.requests.slice(before);
  check(JSON.stringify(sent[0].body).includes('data:image/png;base64,'), 'receipt image was not sent');
  check(sent.every((r) => !r.headers.authorization), 'a key header was sent with no key set');
  await button(chat, 'Accept').click();
  await chat.getByText('Added', { exact: true }).waitFor();
  await close(chat);
  await bring(page, 'expenses');
  await page.locator('#expenses').getByText('Ari paid · even · 2 people').waitFor();
}

// A second tab works on the same saved data; what is open in the first must stay put.
async function twoTabs({ page, context, app }) {
  await createGroup(page, ['Ari', 'Bo']);
  await button(page, 'Add expense').click();
  const form = dialog(page, 'New expense');
  await form.getByLabel('Description').fill('Ferry');
  await form.getByLabel('Amount').fill('20');

  const other = await context.newPage();
  other.on('dialog', (d) => d.accept());
  await other.goto(app);
  await bring(other, 'expenses');
  await button(other.locator('#expenses'), 'Settings').click();
  await button(dialog(other, 'Group settings'), 'Delete group').click();
  await other.getByText('Pick a group above to start tracking expenses.').waitFor();
  await createGroup(other, ['Dee']);
  await other.close();

  await new Promise((r) => setTimeout(r, 500));
  check((await form.getByText('Dee').count()) === 0, 'the open form moved to another group');
  await button(form, 'Add expense').click();
  await form.waitFor({ state: 'hidden' });
  await page.locator('#expenses').getByText('Ari paid · even · 2 people').waitFor();
}

async function lockAKey({ page, shot }) {
  const invented = 'invented-key-not-real';
  const stored = () =>
    page.evaluate(() => JSON.parse(localStorage.getItem('twc-v1') ?? '{}').state?.settings?.apiKeys?.anthropic ?? '');
  await button(page, 'Open settings').click();
  const settings = dialog(page, 'Settings');
  await button(settings, 'Set up passphrase').click();
  const setup = dialog(page, 'Set up passphrase vault');
  await setup.locator('#setup-pass-1').fill('invented passphrase');
  await setup.getByLabel('Confirm passphrase').fill('invented passphrase');
  await button(setup, 'Set up').click();
  await setup.waitFor({ state: 'hidden' });

  await settings.locator('#anthropic-key').fill(invented);
  await button(settings, 'Save').first().click();
  await until(async () => (await stored()).startsWith('enc.v1.'), true, 'saved key is encrypted');
  const all = await page.evaluate(() => JSON.stringify([{ ...localStorage }, { ...sessionStorage }]));
  check(!all.includes(invented), 'key is readable in browser storage');
  await shot('7-vault');

  await page.reload();
  await button(page, 'Open settings').click();
  await button(dialog(page, 'Settings'), 'Unlock').waitFor();
}

export const JOURNEYS = [
  ['first visit', firstVisit],
  ['split a trip', splitATrip],
  ['assistant with a local model', assistant],
  ['two tabs', twoTabs],
  ['lock a key', lockAKey],
];
