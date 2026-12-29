import React, { useRef, useState } from 'react';
import { InfoIcon } from '../icons';
import { LocationIcon, LocationLabel } from './TabBar';

export default function PinnedSection({ entries, revision, error, onOpen, onContextMenu, onReorder }) {
  const drag = useRef(null);
  const [hint, setHint] = useState(null);
  const [draggingId, setDraggingId] = useState(null);
  const endDrag = () => {
    drag.current = null;
    setDraggingId(null);
    setHint(null);
  };
  const isAfter = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    return event.clientY > rect.top + rect.height / 2;
  };

  return (
    <section className="sidebar-pins" aria-label="常驻入口">
      <div className="sidebar-group">常驻入口</div>
      {entries.map(entry => (
        <div
          key={entry.id}
          className={`pin-row${draggingId === entry.id ? ' dragging' : ''}${hint?.id === entry.id ? (hint.after ? ' drop-after' : ' drop-before') : ''}`}
          draggable
          onDragStart={event => {
            event.dataTransfer.effectAllowed = 'move';
            event.dataTransfer.setData('application/x-pav-pinned-entry', entry.id);
            drag.current = { id: entry.id, revision, ids: entries.map(item => item.id) };
            setDraggingId(entry.id);
          }}
          onDragEnd={endDrag}
          onDragOver={event => {
            if (!drag.current || drag.current.id === entry.id) return;
            event.preventDefault();
            setHint({ id: entry.id, after: isAfter(event) });
          }}
          onDrop={event => {
            const origin = drag.current;
            if (!origin) return;
            event.preventDefault();
            event.stopPropagation();
            endDrag();
            const ids = origin.ids.filter(id => id !== origin.id);
            const index = ids.indexOf(entry.id);
            if (index < 0) return;
            ids.splice(index + (isAfter(event) ? 1 : 0), 0, origin.id);
            if (ids.some((id, position) => id !== origin.ids[position])) onReorder(ids, origin.revision);
          }}
        >
          <button
            type="button"
            className="sidebar-item sidebar-pin"
            aria-label={entry.available ? entry.title : `${entry.title}（位置未连接）`}
            aria-description={entry.subtitle || undefined}
            title={entry.path || entry.title}
            onClick={event => onOpen(entry, event.currentTarget)}
            onContextMenu={event => {
              event.preventDefault();
              const { clientX, clientY, currentTarget } = event;
              onContextMenu(entry, currentTarget, clientX || clientY ? { x: clientX, y: clientY } : null);
            }}
          >
            {entry.available ? <LocationIcon kind={entry.target.kind} /> : <InfoIcon />}
            <LocationLabel {...entry} />
            {!entry.available ? <span className="sidebar-copy pin-unavailable">未连接</span> : null}
          </button>
        </div>
      ))}
      {error ? <div className="sidebar-hint">{error}</div> : null}
    </section>
  );
}
