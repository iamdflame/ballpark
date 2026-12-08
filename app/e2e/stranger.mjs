// A stranger on the live site: a clean browser, no wallet, no account. It drags a range, buys it with play money in one
// tap, finds it in the portfolio, sells half, and buys again. Every step is the real page and a real transaction on
// Solana's test network. It records video and writes what happened, with links to the transactions.
//   node app/e2e/stranger.mjs [--url https://ballpark-ecru.vercel.app] [--browser chromium|webkit|firefox] [--phone] [--out dir]
import { appendFileSync, mkdirSync, writeFileSync } from 'node:fs';
import * as playwright from 'playwright';

const arg = (n, d) => (process.argv.includes(n) ? process.argv[process.argv.indexOf(n) + 1] : d);
const url = arg('--url', 'https://ballpark-ecru.vercel.app');
const engine = arg('--browser', 'chromium');
const phone = process.argv.includes('--phone');
const out = arg('--out', `stranger-${engine}${phone ? '-phone' : ''}`);
mkdirSync(out, { recursive: true });
const pw = playwright.default ?? playwright;
const size = phone ? { width: 390, height: 844 } : { width: 1440, height: 900 };
const device = engine === 'webkit' ? pw.devices['iPhone 14'] : pw.devices['Pixel 7'];
const browser = await pw[engine].launch();
const context = await browser.newContext({ ...(phone ? { ...device, viewport: size, screen: size } : { viewport: size }), recordVideo: { dir: out, size } });
const page = await context.newPage();
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
page.on('response', (r) => r.url().startsWith(url) && r.status() >= 500 && errors.push(`${r.status()} ${r.url().slice(url.length)}`));
const steps = [];
const started = Date.now();
const note = (what, extra = {}) => {
  steps.push({ at: Number(((Date.now() - started) / 1000).toFixed(1)), what, ...extra });
  console.log(`${steps.at(-1).at} s  ${what}`, Object.keys(extra).length ? JSON.stringify(extra) : '');
};
const shot = (n) => page.screenshot({ path: `${out}/${n}.png` });
const sheet = page.locator('dialog[open]');
const landed = async (words) => {
  const t = Date.now();
  await Promise.race([
    sheet.getByText(words).waitFor({ timeout: 90_000 }),
    sheet.getByRole('button', { name: 'Back to your range' }).waitFor({ timeout: 90_000 }).then(async () => { throw new Error(`refused: ${(await sheet.innerText()).replace(/\n+/g, ' ').slice(0, 200)}`); }),
  ]);
  const tx = await sheet.locator('a[href*="/tx/"]').first().getAttribute('href');
  return { seconds: Number(((Date.now() - t) / 1000).toFixed(1)), tx };
};

let ok = false;
try {
  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('.trade .buy:not([disabled])').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2_500);
  await shot('1-home');
  note('the home page is live', { range: (await page.locator('.trade .buy-label').innerText()).trim() });

  const grip = await page.locator('.fl-end').boundingBox();
  const [x, y] = [grip.x + grip.width / 2, grip.y + (phone ? grip.height / 2 : Math.min(22, grip.height / 2))];
  await page.mouse.move(x, y);
  await page.mouse.down();
  for (let k = 1; k <= 20; k++) {
    await page.mouse.move(x + k * (phone ? 1.2 : 3), y);
    await page.waitForTimeout(16);
  }
  await page.mouse.up();
  await page.waitForTimeout(500);
  note('dragged the end stake', { range: (await page.locator('.trade .buy-label').innerText()).trim() });

  await page.locator('.trade .buy').click();
  await sheet.locator('.buy').waitFor();
  await shot('2-offer');
  await sheet.locator('.buy').click();
  note('bought with no wallet: the wallet, the money and the trade', await landed("You're in."));
  await page.waitForTimeout(800);
  await shot('3-in');

  await page.getByRole('link', { name: 'See your ranges' }).click();
  await page.locator('.pf-act, .pc-act').first().waitFor({ timeout: 60_000 });
  await page.waitForTimeout(1_500);
  await shot('4-portfolio');
  note('the portfolio shows it', { says: (await page.locator('main h1').innerText()).replace(/\s+/g, ' ') });

  await page.locator('.pf-act, .pc-act').first().click();
  await sheet.getByRole('button', { name: 'Half', exact: true }).click();
  await sheet.locator('.buy').click();
  note('sold half of it', await landed('Sold.'));
  await page.waitForTimeout(800);
  await shot('5-sold');

  await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.locator('.trade .buy:not([disabled])').waitFor({ timeout: 60_000 });
  await page.waitForTimeout(2_500);
  await page.locator('.trade .buy').click();
  if (await sheet.locator('.buy').isVisible().catch(() => false)) await sheet.locator('.buy').click();
  note('bought again, with the wallet already there', await landed("You're in."));
  ok = true;
} catch (e) {
  note(`stopped: ${e.message.split('\n')[0]}`);
  await shot('stopped').catch(() => {});
}
note(`page errors: ${errors.length}`, errors.length ? { errors: [...new Set(errors)].slice(0, 5) } : {});
await context.close();
await browser.close();
const result = { ok, url, browser: engine, phone, at: new Date(started).toISOString(), steps, errors: [...new Set(errors)] };
writeFileSync(`${out}/result.json`, JSON.stringify(result, null, 1));
if (process.env.GITHUB_STEP_SUMMARY)
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${engine}${phone ? ', phone' : ''}: ${ok ? 'a stranger bought, sold and bought again' : 'stopped'}\n\n| Seconds in | What happened | Took | On Solana |\n|---|---|---|---|\n${steps.map((s) => `| ${s.at} | ${s.what}${s.range ? ` (${s.range})` : ''}${s.says ? ` (${s.says})` : ''} | ${s.seconds ? `${s.seconds} s` : ''} | ${s.tx ? `[transaction](${s.tx})` : ''} |`).join('\n')}\n\n`);
process.exit(ok ? 0 : 1);
