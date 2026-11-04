#!/usr/bin/env node
// Real packaged Electron + isolated profile. Source datasets and media are read-only.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const task = process.env.PAV_EVID_TEMP;
assert.ok(task && path.isAbsolute(task), 'PAV_EVID_TEMP required');
const app = process.env.PAV_APP || path.join(root, 'dist/mac-arm64/Photo Album Viewer.app/Contents/MacOS/Photo Album Viewer');
const prefix = process.env.PAV_EVID_PREFIX || 'built';
const output = '/Volumes/1TB/99-管理/报告/cos-parallel-software-20261104/implementation-evidence';
fs.mkdirSync(output, { recursive: true });
const profile = process.env.PAV_EVID_PROFILE || fs.mkdtempSync(path.join(task, `${prefix}-profile-`));
const actual = path.join(os.homedir(), 'Library/Application Support/photo-album-viewer');
for (const name of ['cos-library-catalog-v1.json', 'cos-library-roots-v1.json', 'library-sources-v3.json', 'favorites.json']) {
  if (fs.existsSync(path.join(actual, name))) fs.copyFileSync(path.join(actual, name), path.join(profile, name));
}
const receiptPath = '/Volumes/1TB/99-管理/任务/cos-library-data/发布回执.json';
const publication = JSON.parse(fs.readFileSync(receiptPath));
const hash = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
const favoritesBefore = fs.existsSync(path.join(profile, 'favorites.json')) ? hash(path.join(profile, 'favorites.json')) : null;
const port = await new Promise(resolve => { const s = net.createServer(); s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => resolve(p)); }); });
const child = spawn(app, [`--remote-debugging-port=${port}`, `--user-data-dir=${profile}`, '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'], { stdio: ['ignore', 'pipe', 'pipe'] });
const log = [];child.stdout.on('data', d => log.push(String(d)));child.stderr.on('data', d => log.push(String(d)));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let ws, seq = 0;const pending = new Map(), checks = [];let failure = null;
async function send(method, params = {}) { const id = ++seq; return new Promise((resolve, reject) => { const timer = setTimeout(() => { pending.delete(id); reject(new Error(`CDP timeout ${method}`)); }, 35000); pending.set(id, { resolve: r => { clearTimeout(timer); resolve(r); }, reject });ws.send(JSON.stringify({ id, method, params })); }); }
async function evaluate(expression) { const r = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });if (r.exceptionDetails) throw new Error(JSON.stringify(r.exceptionDetails));return r.result?.value; }
const ipc = (name, ...args) => evaluate(`window.electronAPI.invoke(${JSON.stringify(name)},...${JSON.stringify(args)})`);
async function until(expression, label, timeout = 70000) { const end = Date.now() + timeout; while (Date.now() < end) { if (await evaluate(expression)) return; await delay(100); } throw new Error(`等待超时：${label}`); }
function check(name, ok, detail) { checks.push({ name, ok: Boolean(ok), detail });console.log(`${ok ? 'PASS' : 'FAIL'} ${name}`, JSON.stringify(detail || ''));assert.ok(ok, name); }
async function click(selector) { const found = await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});if(!e)return false;e.click();return true})()`);assert.ok(found, selector); }
async function select(selector, value) { await evaluate(`(()=>{const e=document.querySelector(${JSON.stringify(selector)});e.value=${JSON.stringify(value)};e.dispatchEvent(new Event('change',{bubbles:true}));})()`); }
async function tabs(locations) {
  await send('Page.enable');
  const marker = `seed-${Date.now()}-${Math.random()}`;
  const { identifier } = await send('Page.addScriptToEvaluateOnNewDocument', { source: `window.__pavEvidenceSeed=${JSON.stringify(marker)};localStorage.setItem('pav.tabs.v1',JSON.stringify({tabs:${JSON.stringify(locations)}.map(location=>({history:[location],historyIndex:0})),activeIndex:0}))` });
  await send('Page.reload');
  await until(`window.__pavEvidenceSeed===${JSON.stringify(marker)} && Boolean(document.querySelector('main .grid-card'))`, '新文档网格');
  await send('Page.removeScriptToEvaluateOnNewDocument', { identifier });
}
async function shot(name, width = 1280, height = 900) { await send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false });await until('(()=>{const g=document.querySelector("main .folder-scroll");if(!g)return false;const b=g.getBoundingClientRect();const cards=[...g.querySelectorAll(".grid-card")].filter(c=>{const r=c.querySelector(".grid-card-cover").getBoundingClientRect();return r.top<b.bottom&&r.bottom>b.top});return cards.length>0&&cards.every(c=>{const i=c.querySelector("img");return i?.complete&&i.naturalWidth>0})})()', '可见封面显示完整', 45000).catch(async e => { const detail = await evaluate('(()=>{const g=document.querySelector("main .folder-scroll"),b=g.getBoundingClientRect();return [...g.querySelectorAll(".grid-card")].filter(c=>{const r=c.querySelector(".grid-card-cover").getBoundingClientRect();return r.top<b.bottom&&r.bottom>b.top}).map(c=>({id:c.dataset.key,name:c.textContent,img:c.querySelector("img")?{src:c.querySelector("img").src,complete:c.querySelector("img").complete,width:c.querySelector("img").naturalWidth}:null,rect:{top:c.getBoundingClientRect().top,bottom:c.getBoundingClientRect().bottom}}))})()');fs.writeFileSync(path.join(output, `${prefix}-cover-diagnostic.json`), JSON.stringify(detail,null,2));const snap=await send('Page.captureScreenshot',{format:'png'});fs.writeFileSync(path.join(output,`${prefix}-cover-failure.png`),Buffer.from(snap.data,'base64'));throw e; });const r = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });fs.writeFileSync(path.join(output, `${prefix}-${name}.png`), Buffer.from(r.data, 'base64')); }
async function scroll(top) { await until('Boolean(document.querySelector("main .folder-scroll .grid-card"))', '滚动网格就绪');await evaluate(`(()=>{const g=document.querySelector('main .folder-scroll');g.scrollTop=${top};g.dispatchEvent(new Event('scroll',{bubbles:true}));})()`);await delay(180); }
try {
  let target;
  for (let i = 0; i < 240; i++) { try { target = (await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()).find(t => t.type === 'page' && t.webSocketDebuggerUrl);if (target) break; } catch (_) {} await delay(250); }
  assert.ok(target, '应用窗口');ws = new WebSocket(target.webSocketDebuggerUrl);await new Promise(resolve => ws.addEventListener('open', resolve, { once: true }));ws.addEventListener('message', e => { const r = JSON.parse(String(e.data));const p = pending.get(r.id);if (p) { pending.delete(r.id);r.error ? p.reject(new Error(JSON.stringify(r.error))) : p.resolve(r.result); } });
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  await until('Boolean(window.electronAPI && document.querySelector(".sidebar"))', '启动');
  const state = await ipc('cos-get-person-state');check('实际读取当前发布回执及哈希', state.releaseId === publication.release_id && publication.files.every(f => state.fileHashes.some(s => s.name === f.name && s.sha256 === f.published_sha256)), state);
  check('首次33位喜欢导入应用个人数据', state.likedIds.length === 33 && !state.error, { count: state.likedIds.length, error: state.error });
  await until(`window.electronAPI.invoke('cos-get-status').then(s=>!s.refreshing && s.summary.setCount>=${publication.validation.current_library_set_count})`, '当前完整索引', 120000);
  const status = await ipc('cos-get-status');check('本批入库后当前索引完整读取', status.summary.setCount === publication.validation.current_library_set_count, { setCount: status.summary.setCount });
  const publishedOrder = JSON.parse(fs.readFileSync('/Volumes/1TB/99-管理/任务/cos-library-data/套图顺序.json'));
  const newSet = publishedOrder.sets.find(s => s.canonical_people?.includes('轩萧学姐') && s.positions?.some(p => p.position_number === 107 && p.source_url));
  assert.ok(newSet, 'v3新增轩萧107来源位置');
  const newRecord = await ipc('cos-get-set', newSet.id);
  const newList = await ipc('cos-list-sets', { coserId: newSet.person_ids[0], sortBy: 'sourceOrder', sortDirection: 'desc', limit: 1000 });
  check('v3新入库套图在真实人物来源排序中可见', newRecord?.id === newSet.id && newRecord.imageCount > 0 && newList.items.some(s => s.id === newSet.id && s.sourceOrder === 107), { id: newSet.id, imageCount: newRecord?.imageCount });
  const likes = await ipc('cos-list-cosers', { likedOnly: true, groupSingletons: true, limit: 1000 });check('33位完整喜欢集合且没有其他聚合项', likes.total === 33 && likes.items.every(p => p.liked && p.id !== 'coser:__singletons__'), { total: likes.total });
  const sakura = likes.items.find(p => p.name === '樱落酱');check('樱落19套已确认逐ID入口', sakura?.setCount === 19, sakura);
  const g44 = likes.items.find(p => p.name === 'G44不会受伤');assert.ok(g44);
  check('旧标签名称ID解析到同一人物喜欢', state.personIds?.['coser:G44不会受伤'] === g44.id && state.likedIds.includes(g44.id));
  const options = { coserId: g44.id, sortBy: 'sourceOrder', sortDirection: 'desc', limit: 1000 };
  const list = await ipc('cos-list-sets', options), ids = await ipc('cos-list-set-ids', options);
  check('G44默认来源184已知7未知，编号200开头', list.total === 191 && list.orderInfo.knownCount === 184 && list.orderInfo.unknownCount === 7 && list.items[0].sourceOrder === 200, list.orderInfo);
  check('套图列表与相邻集合逐ID同序且去重', JSON.stringify(ids) === JSON.stringify(list.items.map(s => s.id)) && new Set(ids).size === ids.length, { count: ids.length });
  const searched = await ipc('cos-list-sets', { ...options, query: '兔' }), searchIds = await ipc('cos-list-set-ids', { ...options, query: '兔' });
  check('搜索后的相邻换套集合保持当前筛选和顺序', searched.total > 0 && JSON.stringify(searched.items.map(s => s.id)) === JSON.stringify(searchIds), { count: searched.total });
  const asc = await ipc('cos-list-sets', { ...options, sortDirection: 'asc' });check('升序时未知仍置末', asc.items.slice(-7).every(s => s.sourceOrder === null) && asc.items[0].sourceOrder === 1);
  const historical = list.orderInfo.sources.find(s => s.kind !== 'uploader_directory');const old = await ipc('cos-list-sets', { ...options, sequenceId: historical.id });check('不同来源单独排序且不重复单位', old.orderInfo.knownCount === historical.count && new Set(old.items.map(s => s.id)).size === list.total, { known: old.orderInfo.knownCount });
  await tabs([{ kind: 'cos-cosers' }]);await until('document.querySelectorAll(".person-heart").length>0', '人物按钮');
  const first = await evaluate('document.querySelector("main .person-heart").closest(".grid-card").dataset.key');
  const buttonStyle = await evaluate('(()=>{const s=getComputedStyle(document.querySelector("main .person-heart"));return {color:s.color,background:s.backgroundColor,radius:s.borderRadius}})()');check('已喜欢人物沿用共用红色状态', buttonStyle.color === 'rgb(255, 93, 115)' && buttonStyle.radius === '50%', buttonStyle);
  await click(`.grid-card[data-key="${first}"] .person-heart`);await until(`window.electronAPI.invoke('cos-get-person-state').then(s=>!s.likedIds.includes(${JSON.stringify(first)}))`, '取消喜欢');
  check('点心形不会打开人物套图', await evaluate('document.querySelector(".page-header-title-compact")?.textContent === "按署名"'));
  check('人物喜欢不修改原收藏', !favoritesBefore || hash(path.join(profile, 'favorites.json')) === favoritesBefore);
  await ipc('cos-set-person-liked', first, true);await until('document.querySelector(".cos-person-filter")?.textContent.includes("33")', '喜欢数恢复');
  await click('.cos-person-filter button:nth-child(2)');await shot('people');check('喜欢筛选实际生效', await evaluate('document.querySelector(".cos-person-filter button:nth-child(2)").getAttribute("aria-pressed")==="true"'));
  const loc = { kind: 'cos-sets', viewKind: 'cosers', entity: g44 };
  await tabs([loc, loc]);await until('document.querySelector("select[aria-label=排序]")?.value==="sourceOrder"', '人物默认排序');check('来源控件与人物喜欢入口已连接', await evaluate('Boolean(document.querySelector("select[aria-label=编号来源]")?.value && document.querySelector("button[aria-label=取消喜欢人物]"))'));
  await shot('g44');await click('.cos-order-info button');await until('Boolean(document.querySelector(".grid-section-label"))', '未知分区');
  check('跳到末尾补齐分页且渲染未知分区', await evaluate('document.querySelector("main .folder-scroll").scrollTop>0 && document.querySelector(".grid-section-label").textContent.includes("7 套")'));
  await shot('unknown');await scroll(1400);const topA = await evaluate('document.querySelector("main .folder-scroll").scrollTop');
  await click('[role=tab]:nth-child(2)');await until('Boolean(document.querySelector("main .grid-card"))', '第二标签');await select('select[aria-label="排序"]', 'imageCount');await scroll(700);
  await click('[role=tab]:nth-child(1)');await until(`document.querySelector('select[aria-label="排序"]')?.value==='sourceOrder' && Math.abs(document.querySelector('main .folder-scroll')?.scrollTop-${topA})<1`, '第一标签位置');check('同人物两标签排序与深分页位置独立', true, { topA });
  const openId = await evaluate(`(()=>{const g=document.querySelector('main .folder-scroll'),b=g.getBoundingClientRect();const c=[...g.querySelectorAll('.grid-card')].find(e=>{const r=e.getBoundingClientRect();return r.top>b.top+20&&r.bottom<b.bottom});if(!c)return null;const id=c.dataset.key;c.click();return id})()`);assert.ok(openId, '可见套图');await until('Boolean(document.querySelector("button[aria-label=下一套]"))', '套内');
  const expectedNext = ids[ids.indexOf(openId) + 1];await click('button[aria-label="下一套"]');await until(`localStorage.getItem('pav.tabs.v1')?.includes(${JSON.stringify(expectedNext)})`, '下一套');
  await evaluate("window.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))");await until('Boolean(document.querySelector("select[aria-label=编号来源]"))', '返回人物');await until('document.querySelector("main .folder-scroll")?.scrollTop>0', '最后套图位置');
  check('连续换套返回定位最后一套', await evaluate(`Boolean(document.querySelector('[data-key="${expectedNext}"]'))`), { expectedNext });
  for (const field of ['name', 'imageCount', 'lastModified']) { await select('select[aria-label="排序"]', field);await until(`document.querySelector('select[aria-label="排序"]')?.value===${JSON.stringify(field)}`, field);check(`保留原排序 ${field}`, true); }
  await select('select[aria-label="排序"]', 'sourceOrder');await until('Boolean(document.querySelector("select[aria-label=编号来源]"))', '恢复来源');
  await evaluate("(()=>{const s=JSON.parse(localStorage.getItem('photoViewerSettings')||'{}');s.theme='light';localStorage.setItem('photoViewerSettings',JSON.stringify(s));window.dispatchEvent(new Event('pav:settings-changed'));})()");
  await until("document.documentElement.dataset.theme==='light'", '浅色主题');await shot('light');check('浅色主题控件及封面可用', true);
  await evaluate("(()=>{const s=JSON.parse(localStorage.getItem('photoViewerSettings')||'{}');s.theme='dark';localStorage.setItem('photoViewerSettings',JSON.stringify(s));window.dispatchEvent(new Event('pav:settings-changed'));})()");
  await shot('minimum', 720, 480);check('最小窗口没有横向溢出', await evaluate('document.documentElement.scrollWidth===innerWidth && document.querySelector("main .folder-scroll").clientHeight>150'));
  await send('Emulation.setDeviceMetricsOverride', { width: 1280, height: 900, deviceScaleFactor: 1, mobile: false });
  // Restart renderer and reopen a page to prove preferences come back via the real main-process file.
  await tabs([{ kind: 'cos-cosers' }]);const persisted = JSON.parse(fs.readFileSync(path.join(profile, 'cos-person-preferences-v1.json')));check('人物喜欢实际独立落盘且原收藏完整', persisted.imported && Object.values(persisted.people).filter(p => p.liked).length === 33 && (!favoritesBefore || hash(path.join(profile, 'favorites.json')) === favoritesBefore));
  // Compare real ordinary/person card idle/hover/liked/cancelled states on two tiny fixtures.
  const heartGuard = await new Promise(resolve => {
    const guard = spawn(process.execPath, [path.join(root, 'scripts/evidence-heart-consistency.mjs')], {
      env: { ...process.env, PAV_APP: app, PAV_EVID_TEMP: task, PAV_EVID_PREFIX: `${prefix}-heart-guard` }, stdio: ['ignore', 'pipe', 'pipe']
    });
    guard.stdout.on('data', d => log.push(String(d)));guard.stderr.on('data', d => log.push(String(d)));
    guard.on('error', () => resolve(false));guard.on('exit', code => resolve(code === 0));
  });
  check('人物与普通卡片的四种状态及页头收藏状态一致', heartGuard);
} catch (e) { failure = e;console.error(e.stack); }
finally {
  try { ws?.close(); } catch (_) {}
  child.kill('SIGTERM');await delay(400);
  fs.writeFileSync(path.join(output, `${prefix}-verification.json`), JSON.stringify({ at: new Date().toISOString(), app, appAsarSha256: hash(path.resolve(path.dirname(app), '../Resources/app.asar')), isolatedProfile: profile, publication: publication.release_id, ok: !failure && checks.every(c => c.ok), checks, error: failure?.message || null }, null, 2));
  fs.writeFileSync(path.join(task, `${prefix}-app-console.txt`), log.join(''));
  if (!failure) fs.rmSync(profile, { recursive: true, force: true });
  if (failure) process.exitCode = 1;
}
