import React, { useRef, useState } from 'react';
import { CloseIcon, FolderIcon, GridIcon, HeartIcon, PlusIcon, RotateIcon } from '../icons';

function LocationIcon({ kind, drifted }) {
  let icon = <FolderIcon />;
  if (kind === 'favorites') icon = <HeartIcon />;
  else if (kind?.startsWith('cos-')) icon = <GridIcon />;
  return <span className={`tab-icon${drifted ? ' is-drifted' : ''}`}>{icon}{drifted ? <i className="tab-drift-dot" aria-hidden="true" /> : null}</span>;
}

function LocationLabel({ title, subtitle }) {
  return (
    <span className="sidebar-location">
      <span>{title}</span>
      {subtitle ? <small>{subtitle}</small> : null}
    </span>
  );
}

function TabSection({ pinned, tabs, onSelect, onClose, onReturnHome, onNew, onContextMenu, onReorder }) {
  const drag = useRef(null);
  const [draggingId, setDraggingId] = useState(null);
  const endDrag = () => {
    drag.current = null;
    setDraggingId(null);
  };

  const label = pinned ? '固定标签' : '已打开标签';
  return (
    <section className={pinned ? 'sidebar-pins' : 'sidebar-tabs'} aria-label={label}>
      <div className="sidebar-group">{label}</div>
      <div className="tabbar" role="tablist" aria-label={pinned ? label : '标签页'} aria-orientation="vertical">
        {tabs.map((tab) => (
          <div
            key={tab.id}
            className={`tab-row${draggingId === tab.id ? ' dragging' : ''}`}
            draggable={Boolean(onReorder)}
            onDragStart={(event) => {
              if (!event.dataTransfer) return;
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
              <LocationIcon kind={tab.kind} drifted={tab.drifted} />
              <LocationLabel {...tab} />
            </button>
            {tab.returnLabel ? (
              <button
                className="tab-action"
                type="button"
                aria-label={tab.returnLabel}
                title={tab.returnTitle || tab.returnLabel}
                onClick={() => onReturnHome?.(tab.id)}
              >
                <RotateIcon />
              </button>
            ) : !pinned ? (
              <button
                className="tab-action tab-close"
                type="button"
                aria-label={`关闭 ${tab.title}`}
                title={`关闭 ${tab.title}`}
                onClick={() => onClose?.(tab.id)}
              >
                <CloseIcon />
              </button>
            ) : null}
          </div>
        ))}
      </div>
      {!pinned ? <button className="sidebar-item tab-add" type="button" aria-label="新建标签页" title="新建标签页" onClick={onNew}>
        <PlusIcon />
        <span className="sidebar-copy">新建标签页</span>
      </button> : null}
    </section>
  );
}

export default function TabBar({ tabs, ...actions }) {
  const pinned = tabs.filter(tab => tab.pinned);
  return (
    <>
      {pinned.length ? <TabSection pinned tabs={pinned} {...actions} /> : null}
      <TabSection tabs={tabs.filter(tab => !tab.pinned)} {...actions} />
    </>
  );
}
