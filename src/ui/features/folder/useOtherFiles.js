import { useCallback, useEffect, useState } from 'react';
import { listDirectoryFiles } from '../../data/files';

/** 当前目录的非图片文件；读取失败时给空列表，不阻塞页面。 */
export default function useOtherFiles(source, relativePath, { enabled = true } = {}) {
  const [files, setFiles] = useState([]);
  const [loading, setLoading] = useState(enabled);
  const [error, setError] = useState('');
  const [tick, setTick] = useState(0);
  const reload = useCallback(() => setTick((value) => value + 1), []);

  useEffect(() => {
    if (!source?.sourceId || !enabled) {
      setFiles([]);
      setError('');
      setLoading(false);
      return undefined;
    }
    let alive = true;
    setFiles([]);
    setError('');
    setLoading(true);
    listDirectoryFiles(source, relativePath)
      .then((list) => {
        if (alive) setFiles(list);
      })
      .catch((reason) => {
        if (alive) setError(reason?.message || '读取文件列表失败');
      })
      .finally(() => { if (alive) setLoading(false); });
    return () => {
      alive = false;
    };
  }, [source, relativePath, enabled, tick]);

  return { files, error, loading, reload };
}
