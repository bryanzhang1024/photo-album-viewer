import React, { useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  FolderIcon, VideoIcon, ArchiveIcon, DocumentIcon, AudioIcon, InstallerIcon, FileIcon, HeartIcon
} from '../../icons';
import Thumb from '../../components/Thumb';
import { getCurrentThumbnailMaxEdge } from '../../../common/thumbnail-resolution';
import OriginalDragHandle from './OriginalDragHandle';
import { formatDate } from '../../components/cardModel';
import { fileKindLabel, formatFileSize } from '../../data/files';
import useScrollMemory from '../../hooks/useScrollMemory';

const ROW_HEIGHT = 34;
const PAD_TOP = 34;
const SECTION_HEAD = 28;

const FILE_ICONS = {
  video: VideoIcon,
  archive: ArchiveIcon,
  document: DocumentIcon,
  audio: AudioIcon,
  installer: InstallerIcon
};

/** 窗口化列表：文件夹 / 图片行 + 其他文件段。 */
export default function FolderList({
  items,
  preservePositionScope,
  otherFiles = [],
  rootPath,
  selectedKey,
  selectedKeys,
  relativePath = '',
  isItemFavorited,
  onToggleFavorite,
  onContextMenu,
  onDragStart,
  dragOriginal,
  scrollToIndex,
  onSelect,
  onOpen,
  onOpenFile,
  isPhotoLayer = false,
  sort = { field: 'name', direction: 'asc' },
  onSort
}) {
  const ref = useRef(null);
  const headRef = useRef(null);
  const completedJump = useRef(null);
  const blockDrag = useRef(false);
  const [size, setSize] = useState({ h: 0 });
  const [scrollTop, setScrollTop] = useState(0);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return undefined;
    const measure = () => setSize({ h: el.clientHeight });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const filesTop = PAD_TOP + items.length * ROW_HEIGHT + (otherFiles.length > 0 ? SECTION_HEAD : 0);
  const total = filesTop + otherFiles.length * ROW_HEIGHT + 8;
  const scrollItems = useMemo(() => [...items, ...otherFiles.map(file => ({ ...file, key: `file:${file.name}` }))],
    [items, otherFiles]);
  const offsetForIndex = (index) => index < items.length
    ? PAD_TOP + index * ROW_HEIGHT
    : filesTop + (index - items.length) * ROW_HEIGHT;
  const indexAtOffset = top => top >= filesTop
    ? items.length + Math.floor((top - filesTop) / ROW_HEIGHT)
    : Math.floor(Math.max(0, top - PAD_TOP) / ROW_HEIGHT);
  const rememberScroll = useScrollMemory(ref, {
    slot: 'list', items: scrollItems, preservePositionScope,
    indexAtOffset,
    offsetForIndex,
    ready: size.h > 0,
    onRestore: setScrollTop
  });
  useLayoutEffect(() => {
    const el = ref.current;
    const index = scrollToIndex?.index;
    if (!el || size.h <= 0 || completedJump.current === scrollToIndex
      || !Number.isInteger(index) || index < 0 || index >= scrollItems.length) return;
    const headerHeight = headRef.current?.offsetHeight || 0;
    const top = headerHeight + offsetForIndex(index);
    const nearest = top < el.scrollTop + headerHeight
      ? top - headerHeight
      : Math.max(el.scrollTop, top + ROW_HEIGHT - size.h);
    const nextTop = scrollToIndex.align === 'start' ? top - headerHeight : nearest;
    el.scrollTop = Math.max(0, Math.min(nextTop, el.scrollHeight - size.h));
    setScrollTop(el.scrollTop);
    completedJump.current = scrollToIndex;
  }, [scrollToIndex, size.h, filesTop, items.length, scrollItems.length]);

  const first = Math.max(0, Math.floor((scrollTop - PAD_TOP) / ROW_HEIGHT) - 5);
  const last = Math.min(items.length + otherFiles.length, Math.ceil((scrollTop + size.h) / ROW_HEIGHT) + 5);

  const rowEvents = item => ({
    onClick: event => {
      ref.current?.focus({ preventScroll: true });
      onSelect?.(item, event);
    },
    onContextMenu: event => {
      if (!onContextMenu) return;
      event.preventDefault();
      ref.current?.focus({ preventScroll: true });
      onContextMenu(event, item);
    }
  });

  const visible = [];
  for (let row = first; row < last; row += 1) {
    if (row < items.length) {
      const item = items[row];
      const isFolder = item.kind === 'folder';
      const favorited = isItemFavorited?.(item);
      visible.push(
        <div
          key={item.key}
          data-key={item.key}
          className={`row folder-row${(selectedKey === item.key || selectedKeys?.has(item.key)) ? ' selected' : ''}`}
          style={{ top: PAD_TOP + row * ROW_HEIGHT }}
          {...rowEvents(item)}
          draggable={!isFolder && onDragStart ? true : undefined}
          onPointerDown={event => {
            blockDrag.current = event.button !== 0 || event.ctrlKey || Boolean(event.target.closest('button'));
          }}
          onDragStart={!isFolder && onDragStart ? event => {
            if (blockDrag.current) event.preventDefault();
            else onDragStart(event, item);
          } : undefined}
          onDoubleClick={event => {
            if (!event.metaKey && !event.shiftKey) onOpen?.(item);
          }}
        >
          <div className="c-name">
            {isFolder ? <FolderIcon /> : <Thumb rootPath={rootPath} relativePath={item.relativePath} mtimeMs={item.mtimeMs} size={item.size} maxEdge={getCurrentThumbnailMaxEdge(48, 48)} className="row-thumb" />}
            <span>{item.name}</span>
            {!isFolder && dragOriginal ? <OriginalDragHandle onDrag={() => dragOriginal(item)} /> : null}
            {onToggleFavorite ? (
              <button type="button" className={`icon-button row-heart${favorited ? ' favorited' : ''}`}
                aria-label={favorited ? '取消收藏' : '收藏'} aria-pressed={Boolean(favorited)}
                onDoubleClick={event => event.stopPropagation()}
                onClick={event => { event.stopPropagation(); onToggleFavorite(item); }}>
                <HeartIcon />
              </button>
            ) : null}
          </div>
          {isPhotoLayer ? (
            <div className="c-num">
              {isFolder ? '—' : formatFileSize(item.size)}
            </div>
          ) : (
            <>
              <div className="c-num">{isFolder && item.imageCount > 0 ? item.imageCount.toLocaleString('zh-CN') : '—'}</div>
              <div className="c-num">{isFolder && item.childCount > 0 ? item.childCount.toLocaleString('zh-CN') : '—'}</div>
            </>
          )}
          <div className="c-date">{formatDate(item.mtimeMs)}</div>
        </div>
      );
      continue;
    }

    const file = otherFiles[row - items.length];
    if (!file) continue;
    const Icon = FILE_ICONS[file.kind] || FileIcon;
    const key = `file:${file.name}`;
    visible.push(
      <div
        key={key}
        data-key={key}
        className={`row folder-row file${selectedKey === key ? ' selected' : ''}`}
        style={{ top: filesTop + (row - items.length) * ROW_HEIGHT }}
        {...rowEvents({ ...file, kind: 'file', key, relativePath: [relativePath, file.name].filter(Boolean).join('/') })}
        onDoubleClick={() => onOpenFile?.(file)}
      >
        <div className="c-name"><Icon /><span>{file.name}</span></div>
        {isPhotoLayer ? (
          <div className="c-num">{fileKindLabel(file)} · {formatFileSize(file.size)}</div>
        ) : (
          <>
            <div className="c-kind-cell">{fileKindLabel(file)}</div>
            <div className="c-num">{formatFileSize(file.size)}</div>
          </>
        )}
        <div className="c-date">{formatDate(file.mtimeMs)}</div>
      </div>
    );
  }

  return (
    <div
      ref={ref}
      className={`folder-scroll image-selection-list${isPhotoLayer ? ' photo-layer' : ''}`}
      tabIndex={0}
      aria-label="文件列表"
      onScroll={(event) => {
        setScrollTop(event.currentTarget.scrollTop);
        rememberScroll(event.currentTarget);
      }}
    >
      <div ref={headRef} className="list-head folder-list-head" role="row">
        {(isPhotoLayer ? [
          { label: '名称', field: 'name' },
          { label: '大小 / 类型', field: 'size' },
          { label: '修改日期', field: 'mtimeMs' }
        ] : [
          { label: '名称', field: 'name' },
          { label: '图片 / 类型', field: 'imageCount' },
          { label: '子文件夹 / 大小', field: 'childCount' },
          { label: '修改日期', field: 'mtimeMs' }
        ]).map((column) => {
          const active = sort?.field === column.field;
          const ariaSort = active ? (sort.direction === 'asc' ? 'ascending' : 'descending') : 'none';
          if (!column.field || !onSort) {
            return <div key={column.label} role="columnheader">{column.label}</div>;
          }
          return (
            <button
              key={column.label}
              className={`list-head-cell${active ? ' active' : ''}`}
              type="button"
              role="columnheader"
              aria-sort={ariaSort}
              onClick={() => onSort(column.field)}
            >
              {column.label}
              {active ? <span className="list-head-arrow">{sort.direction === 'asc' ? '↑' : '↓'}</span> : null}
            </button>
          );
        })}
      </div>
      <div className="folder-scroll-inner" style={{ height: total }}>
        {otherFiles.length > 0 ? (
          <div className="file-section-head" style={{ top: PAD_TOP + items.length * ROW_HEIGHT - 4 }}>
            其他文件 · {otherFiles.length}
          </div>
        ) : null}
        {visible}
      </div>
    </div>
  );
}
