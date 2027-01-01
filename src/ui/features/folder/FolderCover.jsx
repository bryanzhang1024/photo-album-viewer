import React, { useEffect, useState } from 'react';
import { FolderIcon } from '../../icons';
import Thumb from '../../components/Thumb';
import { loadFolderCover } from '../../data/directory';
import { getCurrentThumbnailMaxEdge } from '../../../common/thumbnail-resolution';

const EMPTY_SAMPLES = [];

/**
 * 目录卡封面：有子目录且样本足够时用 2×2 拼贴，否则用首图；
 * 容器目录自己没图时按需向下找（有预算、带缓存）。
 */
export default function FolderCover({ item, rootPath, coverMode = 'auto', width, coverHeight, thumbOptions }) {
  const { relativePath, coverSamples = EMPTY_SAMPLES, coverRevision, childCount, mtimeMs } = item;
  const [samples, setSamples] = useState(() => coverSamples.slice(0, 4));

  useEffect(() => {
    setSamples(coverSamples.slice(0, 4));
    if (coverSamples.length >= 3 || childCount === 0) return undefined;
    let alive = true;
    loadFolderCover({ rootPath }, relativePath, mtimeMs).then((next) => {
      if (alive && next.length > coverSamples.length) setSamples(next.slice(0, 4));
    });
    return () => {
      alive = false;
    };
  }, [relativePath, rootPath, coverSamples, coverRevision, childCount, mtimeMs]);

  const collage = coverMode === 'collage' || (coverMode !== 'single' && item.childCount > 0);
  const collageMaxEdge = getCurrentThumbnailMaxEdge((width || 0) / 2, (coverHeight || 0) / 2);
  if (collage && samples.length >= 3) {
    return (
      <div className="collage">
        {samples.map((sample, index) => (
          <Thumb key={sample} rootPath={rootPath} relativePath={sample} coverRevision={coverRevision ?? null} maxEdge={collageMaxEdge || thumbOptions?.maxEdge} priority={index === 0 ? thumbOptions?.priority : 1} deferMs={index === 0 ? 0 : 120} fastScrolling={thumbOptions?.fastScrolling} />
        ))}
      </div>
    );
  }
  if (samples.length > 0) {
    return <Thumb rootPath={rootPath} relativePath={samples[0]} coverRevision={coverRevision ?? null} maxEdge={thumbOptions?.maxEdge} priority={thumbOptions?.priority} fastScrolling={thumbOptions?.fastScrolling} />;
  }
  return (
    <div className="thumb thumb-empty">
      <FolderIcon />
    </div>
  );
}
