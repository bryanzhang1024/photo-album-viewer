import React, { useEffect, useRef, useState } from 'react';
import {
  chooseFavoriteRepairLocation, commitFavoriteRepair, planFavoriteRepair
} from '../../data/favorites';

export function favoriteKey({ collection, id }) {
  return JSON.stringify([collection, id]);
}

const GROUPS = [
  ['verified', '已验证可直接修复'],
  ['review', '需要确认'],
  ['unresolved', '暂未找到']
];

const BUSY_TEXT = {
  nearby: '正在检查已有位置和附近目录…',
  choose: '正在选择位置…',
  scan: '正在检查所选位置…',
  apply: '正在应用修复…'
};

function verifiedChoices(items, existing = new Map()) {
  const choices = new Map(existing);
  const occupied = new Set([...choices.values()].map((candidate) => candidate.path));
  for (const item of items) {
    if (item.status !== 'verified' || choices.has(favoriteKey(item))) continue;
    const candidate = item.candidates.find((option) => option.verified && !occupied.has(option.path));
    if (candidate) {
      choices.set(favoriteKey(item), candidate);
      occupied.add(candidate.path);
    }
  }
  return choices;
}

export function RepairResult({ result, undoBusy, onUndo }) {
  if (!result) return null;
  return (
    <div className="fav-repair-summary">
      <span role="status">{result.message}</span>
      {result.batchId ? (
        <button className="fav-repair-link" type="button" disabled={undoBusy} onClick={onUndo}>
          撤销本次修复
        </button>
      ) : null}
    </div>
  );
}

export default function FavoriteRepairDialog({ target, result, undoBusy, onUndo, onApplied, onClose }) {
  const dialogRef = useRef(null);
  const [plan, setPlan] = useState(null);
  const [choices, setChoices] = useState(new Map());
  const [scope, setScope] = useState('');
  const [busy, setBusy] = useState('nearby');
  const [error, setError] = useState('');
  const [nearbyCheck, setNearbyCheck] = useState(0);

  function showPlan(next, path = '') {
    if (!next?.planId || !Array.isArray(next.items)) throw new Error(next?.error || '无法生成修复方案');
    setPlan(next);
    setChoices(verifiedChoices(next.items));
    setScope(path);
  }

  useEffect(() => {
    const dialog = dialogRef.current;
    if (typeof dialog.showModal === 'function' && !dialog.open) dialog.showModal();
    let active = true;
    planFavoriteRepair(target)
      .then((next) => { if (active) showPlan(next); })
      .catch((reason) => { if (active) setError(reason?.message || '无法检查附近位置'); })
      .finally(() => { if (active) setBusy(''); });
    return () => { active = false; };
  }, [target, nearbyCheck]);

  function checkNearbyAgain() {
    setPlan(null);
    setChoices(new Map());
    setScope('');
    setError('');
    setBusy('nearby');
    setNearbyCheck((previous) => previous + 1);
  }

  async function locate(single) {
    setBusy('choose');
    setError('');
    try {
      const selected = await chooseFavoriteRepairLocation(single && target.collection === 'images' ? 'file' : 'directory');
      if (!selected) return;
      setBusy('scan');
      showPlan(await planFavoriteRepair({ ...(single ? target : {}), selectionId: selected.selectionId }), selected.path);
    } catch (reason) {
      setError(reason?.message || '无法检查所选位置');
    } finally {
      setBusy('');
    }
  }

  function toggle(item, candidate) {
    const key = favoriteKey(item);
    setChoices((current) => {
      const next = new Map(current);
      if (next.get(key)?.id === candidate.id) next.delete(key);
      else next.set(key, candidate);
      return next;
    });
  }

  async function apply() {
    setBusy('apply');
    setError('');
    try {
      const selections = plan.items.flatMap((item) => {
        const candidate = choices.get(favoriteKey(item));
        return candidate ? [{ collection: item.collection, id: item.id, candidateId: candidate.id }] : [];
      });
      const response = await commitFavoriteRepair({ planId: plan.planId, selections });
      if (!response?.success) throw new Error(response?.error || '无法应用修复，请重新检查位置');
      setPlan(null);
      setChoices(new Map());
      setScope('');
      onApplied(response, selections.length);
    } catch (reason) {
      setError(reason?.message || '无法应用修复');
    } finally {
      setBusy('');
    }
  }

  const occupied = new Map([...choices].map(([key, choice]) => [choice.path, key]));
  const unavailable = Boolean(busy || undoBusy);
  const closeDisabled = ['choose', 'apply'].includes(busy) || undoBusy;
  const allowNativeModal = typeof HTMLDialogElement !== 'undefined' && typeof HTMLDialogElement.prototype.showModal === 'function';
  return (
    <dialog
      ref={dialogRef}
      className="fav-repair-dialog"
      role="dialog"
      aria-labelledby="fav-repair-title"
      aria-modal="true"
      open={allowNativeModal ? undefined : true}
      onCancel={(event) => { event.preventDefault(); if (!closeDisabled) onClose(); }}
    >
      <header className="fav-repair-header">
        <h2 id="fav-repair-title">定位与修复收藏</h2>
        <button className="fav-repair-link" type="button" disabled={closeDisabled} onClick={onClose}>关闭</button>
      </header>
      <div className="fav-repair-body" aria-busy={Boolean(busy)}>
        <div className="fav-repair-actions">
          <button type="button" disabled={unavailable} onClick={() => locate(false)}>选择新文件夹批量定位</button>
          {target.id != null ? (
            <button type="button" disabled={unavailable} onClick={() => locate(true)}>
              {target.collection === 'images' ? '选择新文件' : '选择新文件夹'}
            </button>
          ) : null}
          {error ? <button type="button" disabled={unavailable} onClick={checkNearbyAgain}>重新检查附近位置</button> : null}
        </div>
        {scope ? <p className="fav-repair-path">所选位置：{scope}</p> : null}
        {busy ? <p role="status">{BUSY_TEXT[busy]}</p> : null}
        {error ? <p role="alert">{error}</p> : null}
        <RepairResult result={result} undoBusy={unavailable} onUndo={onUndo} />
        {plan?.scanLimited ? <p>只检查了部分范围；可以选更具体的文件夹继续查找。</p> : null}
        {plan && plan.items.length === 0 ? <p>没有需要修复的收藏。</p> : null}
        {plan && GROUPS.map(([group, heading]) => {
          const items = plan.items.filter((item) => item.status === group);
          if (!items.length) return null;
          return (
            <section key={group} className="fav-repair-group">
              <h3>{heading}</h3>
              <ul>
                {items.map((item) => {
                  const key = favoriteKey(item);
                  return (
                    <li key={key}>
                      <div className="fav-repair-path"><span>原位置：</span><span>{item.oldPath}</span></div>
                      {item.candidates.map((candidate) => {
                        const other = occupied.has(candidate.path) && occupied.get(candidate.path) !== key;
                        return (
                          <label key={candidate.id} className="fav-repair-candidate">
                            <input type="checkbox" checked={choices.get(key)?.id === candidate.id}
                              disabled={unavailable || other} onChange={() => toggle(item, candidate)} />
                            <span className="fav-repair-path">
                              <span>{candidate.path}</span>
                              <small>{other ? '已被另一条收藏选用' : candidate.reason}</small>
                            </span>
                          </label>
                        );
                      })}
                    </li>
                  );
                })}
              </ul>
            </section>
          );
        })}
      </div>
      {plan?.items.some((item) => item.candidates.length > 0) ? (
        <footer className="fav-repair-footer">
          <button className="fav-repair-link" type="button" disabled={unavailable || !plan.items.some((item) => item.status === 'verified')}
            onClick={() => setChoices((current) => verifiedChoices(plan.items, current))}>全选已验证</button>
          <button className="fav-repair-link" type="button" disabled={unavailable || choices.size === 0}
            onClick={() => setChoices(new Map())}>取消全选</button>
          <button className="fav-repair-primary" type="button" disabled={unavailable || choices.size === 0} onClick={apply}>
            应用 {choices.size} 项修复
          </button>
        </footer>
      ) : null}
    </dialog>
  );
}
