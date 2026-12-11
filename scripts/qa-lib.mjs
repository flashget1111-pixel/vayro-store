import fs from 'node:fs';
import puppeteer from 'puppeteer-core';

export async function target() {
  const log = fs.readFileSync(`${process.env.HOME}/preview/tunnel.log`, 'utf8');
  const url = log.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/)[0];
  const host = new URL(url).host;
  const doh = await (await fetch(`https://cloudflare-dns.com/dns-query?name=${host}&type=A`, { headers: { accept: 'application/dns-json' } })).json();
  return { url, host, ip: doh.Answer[0].data };
}

export async function launch(t) {
  return puppeteer.launch({
    executablePath: '/usr/bin/google-chrome', headless: 'new',
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--hide-scrollbars', `--host-resolver-rules=MAP ${t.host} ${t.ip}`],
  });
}

export async function mobilePage(browser) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  page.problems = [];
  page.on('pageerror', (e) => page.problems.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (['error', 'warning'].includes(m.type())) page.problems.push(`console.${m.type()}: ${m.text().slice(0, 200)}`); });
  page.on('requestfailed', (r) => page.problems.push(`requestfailed: ${r.url().slice(0, 120)} ${r.failure()?.errorText}`));
  page.on('response', (r) => { if (r.status() >= 400) page.problems.push(`http ${r.status()}: ${r.request().method()} ${r.url().slice(0, 120)}`); });
  return page;
}

export const results = [];
export async function step(page, name, fn, allow = []) {
  const before = page.problems.length;
  try {
    const note = await fn();
    const probs = page.problems.slice(before).filter((x) => !allow.some((a) => a.test(x)));
    results.push({ name, ok: probs.length === 0, note: note || '', probs });
  } catch (e) {
    results.push({ name, ok: false, note: `EXCEPTION ${e.message.slice(0, 200)}`, probs: page.problems.slice(before).filter((x) => !allow.some((a) => a.test(x))) });
  }
}
export function report() {
  for (const r of results) {
    console.log(`${r.ok ? 'PASS' : 'FAIL'}  ${r.name}${r.note ? '  :: ' + r.note : ''}`);
    for (const p of r.probs) console.log(`        ${p}`);
  }
  console.log(`\n${results.filter((r) => r.ok).length}/${results.length} passed`);
}
export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export async function go(page, t, path) {
  const res = await page.goto(t.url + path, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await sleep(300);
  return res.status();
}
