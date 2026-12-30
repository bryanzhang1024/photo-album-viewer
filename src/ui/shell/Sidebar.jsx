import React, { useState } from 'react';
import {
  FolderIcon, HeartIcon, GridIcon, PersonIcon, PlusIcon, CollectionsIcon
} from '../icons';

const NAV_GROUPS = [
  {
    title: '浏览',
    items: [
      { key: 'folder', label: '文件夹', icon: FolderIcon },
      { key: 'favorites', label: '我的收藏', icon: HeartIcon },
      { key: 'recent-comics', label: '最近漫画', icon: GridIcon }
    ]
  },
  {
    title: 'Cos 图库',
    items: [
      { key: 'cos-all', label: '全部作品', icon: GridIcon },
      { key: 'cos-characters', label: '按角色', icon: PersonIcon },
      { key: 'cos-cosers', label: '按署名', icon: PersonIcon },
      { key: 'cos-works', label: '按原作', icon: FolderIcon },
      { key: 'cos-styles', label: '按风格', icon: GridIcon }
    ]
  }
];

/** 同名来源用上级目录区分：/Volumes/Collection → 根；/Volumes/1TB/Collection → 1TB。 */
function sourceSuffix(source) {
  const segments = String(source.rootPath || '').split('/').filter(Boolean);
  const parent = segments.slice(0, -1);
  if (parent.length === 0 || (parent.length === 1 && parent[0] === 'Volumes')) return '根';
  return parent[parent.length - 1];
}

function sourceLabel(source, allSources) {
  const sameLabel = allSources.filter((item) => item.label === source.label);
  if (sameLabel.length < 2) return source.label;
  return `${source.label} · ${sourceSuffix(source)}`;
}

/**
 * 三段侧栏：浏览、Cos 图库、照片来源，底部「打开文件夹」。
 * 照片来源每行悬停出现移除入口；移除只删注册记录，不动磁盘。
 */
export default function Sidebar({
  rail = false,
  overlay = false,
  events,
  children,
  sources = [],
  sourceError = '',
  active = 'folder',
  onNavigate,
  onRequestRemoveSource,
  onReorderSource
}) {
  const [libraryOpen, setLibraryOpen] = useState(false);
  const [draggingId, setDraggingId] = useState('');
  const [dropHint, setDropHint] = useState(null);
  const sourceIds = sources.map((source) => source.sourceId);

  const startDrag = (source, event) => {
    if (!onReorderSource) return;
    setDraggingId(source.sourceId);
    if (event.dataTransfer) {
      event.dataTransfer.effectAllowed = 'move';
      event.dataTransfer.setData('application/x-pav-source', source.sourceId);
    }
  };

  const dragOverRow = (index, event) => {
    if (!draggingId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    setDropHint({ index, after });
    if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
  };

  const dropOnRow = (index, event) => {
    if (!draggingId) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = event.currentTarget.getBoundingClientRect();
    const after = event.clientY > rect.top + rect.height / 2;
    const from = sourceIds.indexOf(draggingId);
    const target = index + (after ? 1 : 0);
    setDraggingId('');
    setDropHint(null);
    if (from < 0) return;
    const remaining = sourceIds.filter((id) => id !== draggingId);
    const insertAt = from < target ? target - 1 : target;
    const nextIds = [
      ...remaining.slice(0, insertAt),
      draggingId,
      ...remaining.slice(insertAt)
    ];
    if (nextIds.join('\n') === sourceIds.join('\n')) return;
    onReorderSource?.(nextIds);
  };

  const endDrag = () => {
    setDraggingId('');
    setDropHint(null);
  };

  return (
    <div className="sidebar-slot" data-rail={rail}>
    <aside className="sidebar" data-rail={rail} data-overlay={overlay} aria-label="侧栏" {...events}>
      <div className="sidebar-locations">{children}</div>
      <button
        type="button"
        className="sidebar-item sidebar-library-toggle"
        aria-label="图库与照片来源"
        aria-expanded={libraryOpen && (!rail || overlay)}
        title="图库与照片来源"
        onClick={() => setLibraryOpen(open => !open)}
      >
        <CollectionsIcon />
        <span className="sidebar-copy">图库与照片来源</span>
        <span className="sidebar-disclosure" aria-hidden="true">{libraryOpen ? '▾' : '▸'}</span>
      </button>
      <div className="sidebar-scroll" hidden={!libraryOpen || (rail && !overlay)}>
        {NAV_GROUPS.map((group) => (
          <React.Fragment key={group.title}>
            <div className="sidebar-group">{group.title}</div>
            {group.items.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  className="sidebar-item"
                  type="button"
                  aria-current={active === item.key ? 'page' : undefined}
                  onClick={(event) => onNavigate?.(item.key, event.currentTarget)}
                >
                  <Icon />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </React.Fragment>
        ))}

        <div className="sidebar-group">照片来源</div>
        {sources.map((source, index) => (
          <div
            key={source.sourceId}
            className={`sidebar-item-row${draggingId === source.sourceId ? ' dragging' : ''}${dropHint?.index === index ? (dropHint.after ? ' drop-after' : ' drop-before') : ''}`}
            draggable={Boolean(onReorderSource)}
            onDragStart={(event) => startDrag(source, event)}
            onDragOver={(event) => dragOverRow(index, event)}
            onDrop={(event) => dropOnRow(index, event)}
            onDragEnd={endDrag}
            title={onReorderSource ? '上下拖动可调整来源顺序' : undefined}
          >
            <button
              className="sidebar-item"
              type="button"
              aria-current={active === source.sourceId ? 'page' : undefined}
              title={source.rootPath}
              onClick={(event) => onNavigate?.(source.sourceId, event.currentTarget)}
            >
              <FolderIcon />
              <span>{sourceLabel(source, sources)}</span>
            </button>
            <button
              className="sidebar-item-remove"
              type="button"
              draggable={false}
              aria-label={`移除来源 ${sourceLabel(source, sources)}`}
              title="移除来源（不会删除磁盘文件）"
              onClick={(event) => onRequestRemoveSource?.(source, event.currentTarget)}
            >
              ×
            </button>
          </div>
        ))}
        {sourceError ? (
          <div className="sidebar-hint">{sourceError}</div>
        ) : sources.length === 0 ? (
          <div className="sidebar-hint">还没有照片来源</div>
        ) : null}
      </div>
      <div className="sidebar-bottom">
        <button
          className="sidebar-item"
          type="button"
          aria-label="打开文件夹"
          title="打开文件夹"
          onClick={(event) => onNavigate?.('open-folder', event.currentTarget)}
        >
          <PlusIcon />
          <span className="sidebar-copy">打开文件夹</span>
        </button>
      </div>
    </aside>
    </div>
  );
}
