#!/usr/bin/env node
// Compare packaged apps with identical synthetic session growth, never the daily profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import sharp from 'sharp';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const task = process.env.PAV_EVID_TEMP;
assert.ok(task && path.isAbsolute(task), 'PAV_EVID_TEMP is required');
const app = process.env.PAV_APP || '/Applications/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer';
const prefix = process.env.PAV_EVID_PREFIX || 'baseline';
const memoryCheck = process.env.PAV_EVID_MEMORY === '1';
const evidence = path.join(root, '.3things/acceptance/evidence/session-performance');
fs.mkdirSync(evidence, { recursive: true });
const profile = fs.mkdtempSync(path.join(task, `${prefix}-profile-`));
const fixture = path.join(task, 'performance-photos');
fs.mkdirSync(fixture, { recursive: true });
const photo = await sharp({ create: { width: 120, height: 160, channels: 3, background: '#365b78' } }).png().toBuffer();
for (let t = 0; t < 13; t++) {
  const dir = path.join(fixture, `tab-${t}`);
  fs.mkdirSync(dir, { recursive: true });
  for (let p = 0; p < 180; p++) {
    const target = path.join(dir, `${String(p).padStart(3, '0')}.png`);
    if (!fs.existsSync(target)) fs.writeFileSync(target, photo);
  }
}
const daily = path.join(os.homedir(), 'Library/Application Support/photo-album-viewer');
for (const file of ['cos-library-catalog-v1.json', 'cos-library-roots-v1.json', 'library-sources-v3.json']) {
  fs.copyFileSync(path.join(daily, file), path.join(profile, file));
}
const port = await new Promise(resolve => {
  const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); });
});
const child = spawn(app, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'], { stdio: ['ignore', 'pipe', 'pipe'] });
const output = [];
child.stdout.on('data', d => output.push(String(d)));
child.stderr.on('data', d => output.push(String(d)));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws, seq = 0;
const pending = new Map();
async function send(method, params = {}) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(method)); }, 60000);
    pending.set(id, { resolve: value => { clearTimeout(timer); resolve(value); }, reject });
    ws.send(JSON.stringify({ id, method, params }));
  });
}
async function evaluate(expression) {
  const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  assert.ok(!result.exceptionDetails, JSON.stringify(result.exceptionDetails));
  return result.result?.value;
}
async function until(expression) {
  for (let i = 0; i < 200; i++) { if (await evaluate(`Boolean(${expression})`)) return; await delay(50); }
  throw new Error(`not ready: ${expression}`);
}
const results = [];
try {
  let target;
  for (let i = 0; i < 120; i++) {
    try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page'); } catch {}
    if (target) break;
    await delay(250);
  }
  assert.ok(target, 'packaged app launched');
  ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));
  ws.addEventListener('message', e => {
    const r = JSON.parse(String(e.data)), p = pending.get(r.id);
    if (p) { pending.delete(r.id); r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result); }
  });
  await send('Page.enable');
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(window.electronAPI && document.querySelector(".sidebar"))');
  const source = await evaluate(`window.electronAPI.invoke('save-source-root-v1',{contractVersion:1,sourceId:null,rootPath:${JSON.stringify(fixture)},label:'性能验证'})`);
  assert.ok(source.ok);
  const cos = await evaluate(`window.electronAPI.invoke('cos-list-cosers',{offset:0,limit:1})`);
  assert.ok(cos.items?.length, 'real read-only COS catalog available');
  for (const kind of memoryCheck ? ['folder'] : ['folder', 'cos']) {
    for (const pages of memoryCheck ? [1000] : [10, 1000]) {
      const tabs = Array.from({ length: 13 }, (_, t) => {
        const history = Array.from({ length: pages }, (_, p) => ({ kind: 'folder', sourceId: source.data.source.sourceId, relativePath: `visited-${p}` }));
        history[pages - 1] = kind === 'folder'
          ? { kind: 'folder', sourceId: source.data.source.sourceId, relativePath: `tab-${t}` }
          : { kind: 'cos-sets', viewKind: 'cosers', entity: { id: cos.items[0].id, name: cos.items[0].name } };
        const browsing = { version: 1, queries: history.map(identity => [identity, '']), memories: history.map(identity => [identity, '', {}]) };
        return { history, historyIndex: pages - 1, browsing };
      });
      const marker = `${kind}-${pages}`;
      const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__perfSeed=${JSON.stringify(marker)};localStorage.setItem('pav.tabs.v1',${JSON.stringify(JSON.stringify({ tabs, activeIndex: 0 }))})` });
      await send('Page.reload');
      await until(`window.__perfSeed===${JSON.stringify(marker)} && document.querySelector('main .folder-scroll [data-key]')`);
      await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
      await delay(800);
      // Warm every page and its thumbnail cache before timing either version.
      await evaluate(`(async()=>{for(let i=0;i<26;i++){document.querySelectorAll('[role=tab]')[(i+1)%13].click();await new Promise(resolve=>setTimeout(resolve,300));}await new Promise(resolve=>setTimeout(resolve,800));})()`);
      let retainedBefore;
      if (memoryCheck) {
        await send('HeapProfiler.collectGarbage');
        retainedBefore = await send('Runtime.getHeapUsage');
      }
      const stats = await evaluate(`(async()=>{
        const timings=[], writes=[], longTasks=[];
        const original=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){const t=performance.now();const result=original.call(this,key,value);if(key==='pav.tabs.v1')writes.push({ms:performance.now()-t,bytes:value.length});return result;};
        const observer=new PerformanceObserver(list=>longTasks.push(...list.getEntries().map(e=>e.duration)));
        observer.observe({type:'longtask',buffered:false});
        const frame=()=>new Promise(resolve=>requestAnimationFrame(resolve));
        const started=performance.now();
        for(let i=0;i<100;i++){
          const index=(i+1)%13;
          const tab=document.querySelectorAll('[role=tab]')[index];
          const t=performance.now();tab.click();
          let frames=0;
          do {await frame();if(performance.now()-t>15000)throw new Error('switch timeout');}
          while(tab.getAttribute('aria-selected')!=='true'||!document.querySelector('main .folder-scroll [data-key]')${kind === 'folder' ? '||!document.querySelector(\'[data-key="image:tab-\'+index+\'/000.png"]\')' : ''}||++frames<2);
          timings.push(performance.now()-t);
          await new Promise(resolve=>setTimeout(resolve,20));
        }
        await new Promise(resolve=>setTimeout(resolve,600));
        observer.disconnect();Storage.prototype.setItem=original;
        const sorted=[...timings].sort((a,b)=>a-b),p=q=>sorted[Math.ceil(sorted.length*q)-1];
        return {switches:timings.length,medianMs:p(.5),p95Ms:p(.95),maxMs:p(1),writes:writes.length,writeMs:writes.reduce((sum,w)=>sum+w.ms,0),payloadChars:writes.at(-1)?.bytes,longTasks:longTasks.length,longTaskMs:longTasks.reduce((a,b)=>a+b,0),elapsedMs:performance.now()-started,heapBytes:performance.memory?.usedJSHeapSize,rawMs:timings};
      })()`);
      stats.heap = await send('Runtime.getHeapUsage');
      if (memoryCheck) {
        await send('HeapProfiler.collectGarbage');
        stats.retainedBefore = retainedBefore;
        stats.retainedAfter = await send('Runtime.getHeapUsage');
        await evaluate(`(async()=>{for(let i=0;i<12;i++){document.querySelector('[role=tab] button').click();await new Promise(resolve=>setTimeout(resolve,100));}await new Promise(resolve=>setTimeout(resolve,600));if(document.querySelectorAll('[role=tab]').length!==1)throw new Error('tabs not closed');})()`);
        await send('HeapProfiler.collectGarbage');
        stats.retainedAfterClosing = await send('Runtime.getHeapUsage');
      }
      results.push({ kind, pagesPerTab: pages, ...stats });
      console.log(JSON.stringify({ prefix, ...results.at(-1), rawMs: undefined }));
      fs.writeFileSync(path.join(evidence, `${prefix}.json`), JSON.stringify({ app, profile, fixture, window: '1280x900', userAgent: await evaluate('navigator.userAgent'), results }, null, 2));
      const shot = await send('Page.captureScreenshot', { format: 'png' });
      fs.writeFileSync(path.join(evidence, `${prefix}-${kind}-${pages}.png`), Buffer.from(shot.data, 'base64'));
    }
  }
} finally {
  if (ws) { try { await evaluate('setTimeout(()=>window.close(),20);true'); } catch {} ws.close(); }
  if (child.exitCode === null) await Promise.race([new Promise(resolve=>child.once('exit',resolve)),delay(6000)]);
  if (child.exitCode === null) child.kill('SIGTERM');
  fs.writeFileSync(path.join(task, `${prefix}-app.log`), output.join(''));
}
