#!/usr/bin/env node
// A two-set fixture, never a full-library refresh; all preference writes are isolated.
import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';
import sharp from 'sharp';
import { verifyHeartCard } from './verify-heart-states.mjs';
const task = process.env.PAV_EVID_TEMP;
if (!task || !path.isAbsolute(task)) throw new Error('PAV_EVID_TEMP required');
const app = process.env.PAV_APP || path.resolve('dist/mac-arm64/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer');
const prefix = process.env.PAV_EVID_PREFIX || 'built';
const output = '/Volumes/1TB/99-管理/报告/cos-parallel-software-20261104/heart-consistency-evidence';
fs.mkdirSync(output, { recursive: true });
const profile = fs.mkdtempSync(path.join(task, `${prefix}-profile-`)), library = path.join(profile, 'fixture-library');
fs.mkdirSync(library);
for (let i = 0; i < 2; i++) {
  const dir = path.join(library, `套图${i}`);fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'cosset.json'), JSON.stringify({ schema: 'cosset/1', id: `heart-fixture-${i}`, display_name: `按钮对照人物｜套图${i}`, cosers: ['按钮对照人物'], characters: [], looks: [], works: [], themes: [], type: '测试夹具' }));
  await sharp({ create: { width: 90, height: 120, channels: 3, background: i ? '#486d90' : '#806748' } }).png().toFile(path.join(dir, '001.png'));
}
fs.writeFileSync(path.join(profile, 'cos-library-roots-v1.json'), JSON.stringify({ version: 1, roots: [{ id: 'heart-fixture', path: library, kind: 'sets', label: '按钮状态测试' }] }));
const port = await new Promise(resolve => { const s = net.createServer();s.listen(0, '127.0.0.1', () => { const p = s.address().port;s.close(() => resolve(p)); }); });
const child = spawn(app, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding'], { env: { ...process.env, PAV_TEST_APPROVED_ROOTS: library }, stdio: ['ignore', 'pipe', 'pipe'] });
const consoleLog = [];child.stdout.on('data', d => consoleLog.push(String(d)));child.stderr.on('data', d => consoleLog.push(String(d)));
let ws, seq = 0, error = null;const pending = new Map(), results = {};
const delay = ms => new Promise(r => setTimeout(r, ms));
async function send(method, params = {}) { const id = ++seq;return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error(method)), 20000);pending.set(id, { resolve: v => { clearTimeout(timer);resolve(v); }, reject });ws.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));return r.result.value; }
async function until(expression, label) { const deadline = Date.now() + 20000;while (Date.now() < deadline) { if (await evaluate(expression)) return;await delay(35); }throw new Error(`等待${label}超时`); }
async function tabs(location) {
  await send('Page.enable');
  const marker = `seed-${Date.now()}-${Math.random()}`;
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__pavEvidenceSeed=${JSON.stringify(marker)};localStorage.setItem('pav.tabs.v1',JSON.stringify({tabs:[{history:[${JSON.stringify(location)}],historyIndex:0}],activeIndex:0}))` });
  await send('Page.reload');
  await until(`window.__pavEvidenceSeed===${JSON.stringify(marker)} && Boolean(document.querySelector('main .grid-card'))`, '新文档网格');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}
async function shot(name) { const r = await send('Page.captureScreenshot', { format: 'png' });fs.writeFileSync(path.join(output, `${prefix}-${name}.png`), Buffer.from(r.data, 'base64')); }
try {
  let target;
  for (let i = 0; i < 120; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(p => p.type === 'page' && p.webSocketDebuggerUrl);if (target) break; } catch (_) {} await delay(200); }
  if (!target) throw new Error('应用未启动');ws = new WebSocket(target.webSocketDebuggerUrl);await new Promise(r => ws.addEventListener('open', r, { once: true }));ws.addEventListener('message', e => { const r = JSON.parse(String(e.data)), p = pending.get(r.id);if (p) { pending.delete(r.id);r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result); } });
  await send('Emulation.setFocusEmulationEnabled', { enabled: true });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(window.electronAPI && document.querySelector("main"))', '软件入口');
  await evaluate("window.electronAPI.invoke('cos-get-person-state')");
  const likesBefore = await evaluate("window.electronAPI.invoke('cos-get-person-state').then(s=>s.likedIds)");
  await tabs({ kind: 'cos-cosers' });
  results.person = await verifyHeartCard({ selector: 'main .person-heart', evaluate, send, until, onState: name => shot(`person-${name}`) });await shot('person-restored');
  await tabs({ kind: 'cos-sets', viewKind: 'all' });
  results.ordinary = await verifyHeartCard({ selector: 'main .card-heart', evaluate, send, until, onState: name => shot(`ordinary-${name}`) });await shot('ordinary-restored');
  results.sameStates = JSON.stringify(results.person.states) === JSON.stringify(results.ordinary.states);
  await tabs({ kind: 'cos-sets', viewKind: 'cosers', entity: { id: 'coser:按钮对照人物', name: '按钮对照人物' } });
  const header = 'button[aria-label="喜欢人物"],button[aria-label="取消喜欢人物"]';
  const firstHeader = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(header)});e.click();return true})()`);
  await until('document.querySelector("button[aria-label=取消喜欢人物]")?.getAttribute("aria-pressed")==="true"', '人物页头喜欢');
  results.header = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(header)});return {favorited:e.classList.contains('favorited'),color:getComputedStyle(e).color,opacity:Number(getComputedStyle(e).opacity)}})()`);
  await evaluate(`document.querySelector(${JSON.stringify(header)}).click()`);
  await until('Boolean(document.querySelector("button[aria-label=喜欢人物]"))', '恢复人物喜欢');
  await tabs({ kind: 'cos-set', setId: 'heart-fixture-0', name: '套图0' });
  const ordinaryHeader = 'button[aria-label="收藏这个套图"]';
  await until(`Boolean(document.querySelector(${JSON.stringify(ordinaryHeader)}))`, '普通页头');
  await evaluate(`document.querySelector(${JSON.stringify(ordinaryHeader)}).click()`);
  await until(`document.querySelector(${JSON.stringify(ordinaryHeader)})?.getAttribute('aria-pressed')==='true'`, '普通页头收藏');
  results.ordinaryHeader = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(ordinaryHeader)});return {favorited:e.classList.contains('favorited'),color:getComputedStyle(e).color,opacity:Number(getComputedStyle(e).opacity)}})()`);
  await evaluate(`document.querySelector(${JSON.stringify(ordinaryHeader)}).click()`);
  await until(`document.querySelector(${JSON.stringify(ordinaryHeader)})?.getAttribute('aria-pressed')==='false'`, '恢复普通页头收藏');
  results.headerMatches = JSON.stringify(results.header) === JSON.stringify(results.ordinaryHeader);
  const likesAfter = await evaluate("window.electronAPI.invoke('cos-get-person-state').then(s=>s.likedIds)");
  results.likesRestored = JSON.stringify([...likesBefore].sort()) === JSON.stringify([...likesAfter].sort());
  if (!results.person.pass || !results.ordinary.pass || !results.sameStates || !results.header.favorited || !results.headerMatches || !results.likesRestored) throw new Error('人物与普通卡片四状态或页头收藏状态不一致');
} catch (e) { error = e.message;console.error(e.stack); }
finally {
  try { ws?.close(); } catch (_) {} child.kill('SIGTERM');await delay(300);
  const report = { at: new Date().toISOString(), app, appAsarSha256: crypto.createHash('sha256').update(fs.readFileSync(path.resolve(path.dirname(app), '../Resources/app.asar'))).digest('hex'), ok: !error, error, results, profile, libraryScope: 'only 2 generated fixture sets, no user-library scan' };
  fs.writeFileSync(path.join(output, `${prefix}-verification.json`), JSON.stringify(report, null, 2));fs.writeFileSync(path.join(task, `${prefix}-console.txt`), consoleLog.join(''));console.log(JSON.stringify(report, null, 2));
  if (!error) fs.rmSync(profile, { recursive: true, force: true });if (error) process.exitCode = 1;
}
