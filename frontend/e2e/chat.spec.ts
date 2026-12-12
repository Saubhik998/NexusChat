import { randomBytes } from 'node:crypto';
import { expect, test, type Browser, type Page } from '@playwright/test';

const password = 'NexusChat-test-Password-42';

async function register(browser: Browser, displayName: string, tag: string) {
  const context = await browser.newContext();
  const page = await context.newPage();
  const pageErrors: string[] = [];
  const upgraded = page.waitForEvent('websocket', { predicate: socket => socket.url().includes('/socket.io/'), timeout: 20_000 });
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  const username = displayName.toLowerCase() + '_' + tag;
  await page.getByLabel('Display name').fill(displayName);
  await page.getByLabel('Username').fill(username);
  await page.getByLabel('Email address').fill(username + '@example.com');
  await page.getByLabel('Password', { exact: true }).fill(password);
  const gate = page.getByLabel('Beta access code');
  if (await gate.isVisible()) {
    if (!process.env.NEXUS_E2E_REGISTRATION_CODE) throw new Error('The isolated beta test needs its registration code.');
    await gate.fill(process.env.NEXUS_E2E_REGISTRATION_CODE);
  }
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
  await expect(page.getByText('Connected', { exact: true })).toBeVisible();
  expect((await upgraded).url()).toContain('transport=websocket');
  return { page, context, username, displayName, pageErrors };
}

async function connect(alice: Awaited<ReturnType<typeof register>>, bob: Awaited<ReturnType<typeof register>>) {
  await alice.page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await alice.page.getByLabel('Exact username').fill(bob.username);
  await alice.page.getByRole('button', { name: 'Search', exact: true }).click();
  await alice.page.getByRole('button', { name: 'Send request' }).click();
  await expect(alice.page.getByText('Contact request sent.')).toBeVisible();
  await bob.page.getByRole('link', { name: 'Contacts', exact: true }).click();
  await bob.page.getByRole('button', { name: 'Accept', exact: true }).click();
  await expect(bob.page.getByRole('button', { name: 'Message', exact: true })).toBeVisible();
  const accepted = alice.page.locator('section').filter({ has: alice.page.getByRole('heading', { name: 'Accepted contacts' }) })
    .filter({ hasNot: alice.page.getByRole('heading', { name: 'Find a contact' }) });
  await accepted.getByRole('button', { name: 'Message', exact: true }).click();
  await expect(alice.page.getByRole('heading', { name: bob.displayName, exact: true })).toBeVisible();
  await bob.page.getByRole('button', { name: 'Message', exact: true }).click();
  await expect(bob.page.getByRole('heading', { name: alice.displayName, exact: true })).toBeVisible();
}

async function send(page: Page, text: string) {
  const input = page.getByRole('textbox', { name: 'Message', exact: true });
  await expect(input).toBeEnabled();
  await input.fill(text);
  await input.press('Enter');
  await expect(page.getByRole('region', { name: 'Message history' }).getByText(text, { exact: true })).toBeVisible();
}

test('two-account messaging, receipts, offline recovery, authorization, and groups', async ({ browser }, testInfo) => {
  const tag = randomBytes(5).toString('hex');
  const alice = await register(browser, 'Alice', tag);
  const bob = await register(browser, 'Bob', tag);
  const charlie = await register(browser, 'Charlie', tag);
  const screenshots = process.env.NEXUS_SCREENSHOTS;
  try {
    await connect(alice, bob);
    const transcript = (page: Page) => page.getByRole('region', { name: 'Message history' });
    await alice.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Checking in before the meeting.');
    await expect(bob.page.getByText('Alice is typing…')).toBeVisible();
    await alice.page.getByRole('button', { name: 'Send message' }).click();
    await expect(transcript(bob.page).getByText('Checking in before the meeting.')).toBeVisible();
    await expect(transcript(alice.page).getByText('Read', { exact: true })).toBeVisible();
    await bob.page.getByRole('button', { name: 'Reply to message' }).click();
    await send(bob.page, 'I will be there in two minutes.');
    await expect(transcript(alice.page).getByText('Original message')).toBeVisible();
    if (screenshots) await alice.page.screenshot({ path: screenshots + '/desktop-chat.png' });
    const url = alice.page.url();
    await charlie.page.goto(url);
    await expect(charlie.page.getByRole('heading', { name: 'Conversation unavailable' })).toBeVisible();

    const original = transcript(alice.page).locator('article').filter({ hasText: 'Checking in before the meeting.' });
    await original.getByRole('button', { name: 'Edit message' }).click();
    await alice.page.getByRole('textbox', { name: 'Message', exact: true }).fill('Checking in before our call.');
    await alice.page.getByRole('button', { name: 'Save edit' }).click();
    await expect(transcript(bob.page).getByText('Checking in before our call.')).toBeVisible();
    await original.or(transcript(alice.page).locator('article').filter({ hasText: 'Checking in before our call.' }))
      .getByRole('button', { name: 'Delete message' }).click();
    await alice.page.getByRole('dialog', { name: 'Delete message' }).getByRole('button', { name: 'Delete message' }).click();
    await expect(transcript(bob.page).getByText('Checking in before our call.')).toHaveCount(0);
    await expect(transcript(bob.page).getByText('Message expired')).toBeVisible();

    await bob.context.setOffline(true);
    await send(alice.page, 'This arrives after reconnect.');
    await bob.context.setOffline(false);
    await bob.page.reload();
    await expect(transcript(bob.page).getByText('This arrives after reconnect.')).toBeVisible();

    await alice.page.getByRole('link', { name: 'Groups', exact: true }).click();
    await alice.page.getByLabel('Group name').fill('Design Review');
    await alice.page.getByRole('button', { name: 'Create group' }).click();
    await expect(alice.page.getByRole('heading', { name: 'Design Review' })).toBeVisible();
    await send(alice.page, 'Before Bob joined.');
    await alice.page.getByRole('button', { name: 'Group details' }).click();
    await alice.page.getByLabel('Invite a contact').selectOption({ label: 'Bob' });
    await alice.page.getByRole('button', { name: 'Send invitation' }).click();
    await expect(alice.page.getByText('Invitation sent.')).toBeVisible();
    await bob.page.getByRole('link', { name: 'Groups', exact: true }).click();
    await bob.page.getByRole('button', { name: 'Join group' }).click();
    await expect(bob.page.getByRole('heading', { name: 'Design Review' })).toBeVisible();
    await expect(transcript(bob.page).getByText('Before Bob joined.')).toHaveCount(0);
    await alice.page.getByRole('button', { name: 'Close dialog' }).click();
    await send(alice.page, 'Ready for design review.');
    await expect(transcript(bob.page).getByText('Ready for design review.')).toBeVisible();
    await alice.page.getByRole('button', { name: 'Group details' }).click();
    await alice.page.getByRole('button', { name: 'Remove', exact: true }).click();
    await alice.page.getByRole('button', { name: 'Confirm removal' }).click();
    await expect(bob.page.getByRole('heading', { name: 'Conversation unavailable' })).toBeVisible();
    if (screenshots) await alice.page.getByRole('button', { name: 'Close dialog' }).click();

    await alice.page.goto(url);
    await expect(transcript(alice.page).getByText('This arrives after reconnect.')).toBeVisible();
    for (const width of [1440, 768, 360]) {
      await alice.page.setViewportSize({ width, height: 840 });
      await expect(alice.page.getByRole('textbox', { name: 'Message', exact: true })).toBeVisible();
      expect(await alice.page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    }
    if (screenshots) await alice.page.screenshot({ path: screenshots + '/mobile-chat.png' });
    await alice.page.getByRole('button', { name: 'Back to conversations' }).click();
    await alice.page.getByRole('link', { name: 'Settings', exact: true }).click();
    await alice.page.getByRole('button', { name: 'Sign out' }).click();
    await expect(alice.page.getByRole('heading', { name: 'Welcome back' })).toBeVisible();
    if (screenshots) {
      await alice.page.setViewportSize({ width: 1440, height: 900 });
      await alice.page.screenshot({ path: screenshots + '/sign-in.png' });
      await testInfo.attach('Desktop chat', { path: screenshots + '/desktop-chat.png', contentType: 'image/png' });
    }
    await alice.page.getByLabel('Email address').fill(alice.username + '@example.com');
    await alice.page.getByLabel('Password', { exact: true }).fill(password);
    await alice.page.getByRole('button', { name: 'Sign in', exact: true }).click();
    await expect(alice.page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    await alice.page.goto(url);
    await expect(transcript(alice.page).getByText('This arrives after reconnect.')).toBeVisible();
    expect([...alice.pageErrors, ...bob.pageErrors, ...charlie.pageErrors]).toEqual([]);
  } finally { await Promise.all([alice.context.close(), bob.context.close(), charlie.context.close()]); }
});

test('message becomes unavailable on both clients after five real minutes @slow', async ({ browser }) => {
  test.setTimeout(440_000);
  const tag = randomBytes(5).toString('hex');
  const alice = await register(browser, 'Alice', tag);
  const bob = await register(browser, 'Bob', tag);
  try {
    await connect(alice, bob);
    const live = 'This message expires after five minutes.';
    const offline = 'This message must never reach a late reconnect.';
    await send(alice.page, live);
    await expect(bob.page.getByRole('region').getByText(live, { exact: true })).toBeVisible();
    const late = await browser.newContext({ storageState: await bob.context.storageState() });
    try {
      const page = await late.newPage();
      await late.setOffline(true);
      await send(alice.page, offline);
      await expect(alice.page.getByRole('region').getByText(live, { exact: true })).toHaveCount(0, { timeout: 320_000 });
      await expect(bob.page.getByRole('region').getByText(live, { exact: true })).toHaveCount(0, { timeout: 5000 });
      await expect(alice.page.getByRole('heading', { name: 'No active messages' })).toBeVisible({ timeout: 9000 });
      await late.setOffline(false);
      await page.goto(bob.page.url());
      await expect(page.getByRole('heading', { name: 'No active messages' })).toBeVisible();
      await expect(page.getByText(offline, { exact: true })).toHaveCount(0);
      await bob.page.reload();
      await expect(bob.page.getByRole('heading', { name: 'No active messages' })).toBeVisible();
    } finally { await late.close(); }
  } finally { await Promise.all([alice.context.close(), bob.context.close()]); }
});
