/** Real CSS/input checks shared by the product evidence scripts. No user data access. */
export async function verifyHeartCard({ selector, evaluate, send, until, onState }) {
  const quoted = JSON.stringify(selector);
  const button = `document.querySelector(${quoted})`;
  const snapshot = async () => { await until(`Boolean(${button})`, '心形重载'); return evaluate(`(()=>{const e=${button},s=getComputedStyle(e);return {pressed:e.getAttribute('aria-pressed')==='true',opacity:Number(s.opacity),color:s.color,fill:getComputedStyle(e.querySelector('svg')).fill,background:s.backgroundColor,radius:s.borderRadius}})()`); };
  const settle = async () => {
    await evaluate('new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))');
    await until(`(()=>{const e=${button};if(!e)return false;const x=getComputedStyle(e).opacity;return x==='0'||x==='1'})()`, '心形状态稳定');
  };
  const outside = async () => { await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 5, y: 60 });await evaluate(`${button}?.blur()`);await settle(); };
  const hover = async () => {
    await until(`Boolean(${button})`, '心形重载');
    const point = await evaluate(`(()=>{const r=${button}.closest('.grid-card').querySelector('.grid-card-cover').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });await settle();
    await until(`(()=>{const e=${button};return e && getComputedStyle(e).opacity==='1'})()`, '心形悬停动画完成');
  };
  const toggle = async desired => {
    if ((await snapshot()).pressed === desired) return;
    await until(`Boolean(${button})`, '心形重载');
    const point = await evaluate(`(()=>{const r=${button}.getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()`);
    await send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...point });
    for (const type of ['mousePressed', 'mouseReleased']) await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 });
    await until(`${button}?.getAttribute('aria-pressed')===${JSON.stringify(String(desired))}`, '喜欢保存');
  };
  const original = (await snapshot()).pressed;
  const states = {};
  const record = async name => { states[name] = await snapshot(); if (onState) await onState(name, states[name]); };
  try {
    await toggle(false);await outside();await record('idle');
    await hover();await record('hover');
    await toggle(true);await outside();await record('liked');
    await toggle(false);await outside();await record('cancelled');
  } finally { await toggle(original);await outside(); }
  const red = 'rgb(255, 93, 115)';
  const pass = states.idle.opacity === 0 && states.hover.opacity === 1 && states.hover.color === 'rgb(255, 255, 255)'
    && states.liked.opacity === 1 && states.liked.color === red && states.liked.fill === red && states.cancelled.opacity === 0;
  return { pass, original, states };
}
