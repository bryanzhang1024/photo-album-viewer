import React from 'react';
import { HeartIcon, StarIcon } from '../icons';
import './card.css';

/**
 * 共用卡片：文件夹页与 Cos 页共用同一套尺寸、文字层级、收藏与选中行为。
 *
 * - 虚拟网格传 width / coverHeight（行高由网格算）；流式网格不传，封面按 3:4 比例。
 * - name / meta 由调用方按来源给（目录名 + 张数日期，或 Cos 清理名 + 作品张数），
 *   版式在这里固定，文字规则由来源决定。
 * - cover 由调用方给（目录拼贴、Cos 单图、照片缩略图）。
 * - badge 由调用方给短标记（目前只有 Cos 套图的「新」）：守在封面左上角，不吃点击。
 * - 不传 onToggleFavorite 时不渲染心形：Cos 页的收藏入口要到 S3 才接，先不摆假按钮。
 */
export default function GridCard({
  dataKey,
  width,
  coverHeight,
  selected = false,
  contain = false,
  favorited = false,
  favoriteLabel = null,
  personLike = false,
  actionFeedback = null,
  detail = null,
  favoriteDisabled = false,
  badge = null,
  name,
  meta,
  cover,
  showName = true,
  onClick,
  onToggleFavorite,
  onContextMenu,
  onDragStart
}) {
  return (
    <article
      data-key={dataKey}
      className={`grid-card${selected ? ' selected' : ''}`}
      style={width ? { width } : undefined}
      onClick={onClick}
      onContextMenu={(event) => {
        if (!onContextMenu) return;
        event.preventDefault();
        onContextMenu(event);
      }}
    >
      <div
        className={`grid-card-cover${contain ? ' contain' : ''}${coverHeight ? '' : ' grid-card-cover-ratio'}`}
        draggable={onDragStart ? true : undefined}
        onDragStart={onDragStart}
        style={coverHeight ? { height: coverHeight } : undefined}
      >
        {cover}
        {badge ? <span className="card-badge">{badge}</span> : null}
        {onToggleFavorite ? (
          <button
            className={`card-heart${personLike ? ' person-star' : ''}${favorited ? ' favorited' : ''}`}
            disabled={favoriteDisabled}
            type="button"
            aria-label={favoriteLabel || (favorited ? '取消收藏' : '收藏')}
            title={favoriteLabel || (favorited ? '取消收藏' : '收藏')}
            aria-pressed={favorited}
            onClick={(event) => {
              event.stopPropagation();
              onToggleFavorite();
            }}
          >
            {personLike ? <StarIcon /> : <HeartIcon />}
          </button>
        ) : null}
        {actionFeedback ? <span className="card-action-feedback" role="status">{actionFeedback}</span> : null}
      </div>
      {showName ? <div className="grid-card-name">{name}</div> : null}
      {meta ? <div className="grid-card-meta">{meta}</div> : null}
      {detail ? <div className="grid-card-detail">{detail}</div> : null}
    </article>
  );
}
