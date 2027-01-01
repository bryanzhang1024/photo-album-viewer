import { getThumbnailMaxEdge } from '../../src/common/thumbnail-resolution';

test('thumbnail resolution buckets cover the physical DPR edge without undersampling', () => {
  expect(getThumbnailMaxEdge(162, 215, 2)).toBe(480);
  expect(getThumbnailMaxEdge(300, 200, 1)).toBe(360);
  expect(getThumbnailMaxEdge(600, 400, 2)).toBe(1200);
  expect(getThumbnailMaxEdge(0, 100, 2)).toBeUndefined();
});
