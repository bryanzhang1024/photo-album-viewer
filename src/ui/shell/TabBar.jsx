import React, { useRef, useState } from 'react';
import { CloseIcon, FolderIcon, GridIcon, HeartIcon, PlusIcon } from '../icons';

export function LocationIcon({ kind }) {
  if (kind === 'favorites') return <HeartIcon />;
  if (kind?.startsWith('cos-')) return <GridIcon />;
  return <FolderIcon />;
}

export function LocationLabel({ title, subtitle }) {
  return (
    <span className="sidebar-location">
      <span>{title}</span>
      {subtitle ? <small>{subtitle}</small> : null}
    </span>
  );
}

export default function TabBar({ tabs = [], onSelect, onClose, onNew, onContextMenu, onReorder }) {
  const drag = useRef(null);
  const [draggingId, setDraggingId] = useState(null);
  const endDrag = () => {
    drag.current = null;
    setDraggingId(null);
  };

  return (
    <section className="sidebar-tabs" aria-label="已打开标签">
      <div className="sidebar-group">已打开标签</div>
      <div className="tabbar" role="tablist" aria-label="标签页" aria-orientation="vertical">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={draggingId === tab.id ? 'tab-row dragging' : 'tab-row'}
            draggable={Boolean(onReorder)}
            onDragStart={(event) => {
              event.dataTransfer.effectAllowed = 'move';
              event.dataTransfer.setData('application/x-pav-tab', tab.id);
              drag.current = tab.id;
              setDraggingId(tab.id);
            }}
            onDragEnd={endDrag}
            onDragOver={(event) => {
              if (drag.current && drag.current !== tab.id) event.preventDefault();
            }}
            onDrop={(event) => {
              if (!drag.current) return;
              event.preventDefault();
              event.stopPropagation();
              if (drag.current !== tab.id) onReorder?.(drag.current, tab.id);
              endDrag();
            }}
          >
            <button
              className="sidebar-item tab"
              type="button"
              role="tab"
              aria-label={tab.title}
              aria-description={tab.subtitle || undefined}
              aria-selected={Boolean(tab.active)}
              title={tab.path || tab.title}
              onClick={() => onSelect?.(tab.id)}
              onContextMenu={(event) => {
                if (!onContextMenu) return;
                event.preventDefault();
                onContextMenu(event, tab.id);
              }}
            >
              <LocationIcon kind={tab.kind} />
              <LocationLabel {...tab} />
            </button>
            <button
              className="tab-close"
              type="button"
              aria-label={`关闭 ${tab.title}`}
              title={`关闭 ${tab.title}`}
              onClick={() => onClose?.(tab.id)}
            >
              <CloseIcon />
            </button>
          </div>
        ))}
      </div>
      <button className="sidebar-item tab-add" type="button" aria-label="新建标签页" title="新建标签页" onClick={onNew}>
        <PlusIcon />
        <span className="sidebar-copy">新建标签页</span>
      </button>
    </section>
  );
}
