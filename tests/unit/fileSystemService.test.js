/** @jest-environment node */

const path = require('path');
const {
  getAlbumImagesPage,
  clearAlbumImageMetadataCache,
  SUPPORTED_FORMATS
} = require('../../src/main/services/FileSystemService');
const { createFsMock } = require('../helpers/fsMock');

describe('FileSystemService', () => {
  let mockFs;
  let consoleErrorSpy;

  beforeEach(() => {
    consoleErrorSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    if (consoleErrorSpy) {
      consoleErrorSpy.mockRestore();
      consoleErrorSpy = null;
    }
    if (mockFs && typeof mockFs.restore === 'function') {
      mockFs.restore();
      mockFs = null;
    }
  });

  test('SUPPORTED_FORMATS lists common image extensions', () => {
    expect(SUPPORTED_FORMATS).toEqual(
      expect.arrayContaining(['.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp'])
    );
  });

  test('SUPPORTED_FORMATS 包含 HEIC/HEIF/AVIF，文件夹模式可以直接列出', () => {
    expect(SUPPORTED_FORMATS).toEqual(
      expect.arrayContaining(['.heic', '.heif', '.avif'])
    );
  });

  test('getAlbumImagesPage returns paginated sorted images', async () => {
    mockFs = createFsMock({
      '/albums/big': {
        '2.jpg': Buffer.from('image-2'),
        '10.jpg': Buffer.from('image-10'),
        '1.jpg': Buffer.from('image-1')
      }
    });

    clearAlbumImageMetadataCache('/albums/big');

    const page = await getAlbumImagesPage('/albums/big', {
      offset: 0,
      limit: 2,
      sortBy: 'name',
      sortDirection: 'asc'
    });

    expect(page.success).toBe(true);
    expect(page.totalCount).toBe(3);
    expect(page.images).toHaveLength(2);
    expect(page.images.map((image) => image.name)).toEqual(['1.jpg', '2.jpg']);
    expect(page.hasMore).toBe(true);
  });

  test('getAlbumImagesPage forceRefresh rebuilds metadata cache', async () => {
    mockFs = createFsMock({
      '/albums/refresh-cache': {
        '1.jpg': Buffer.from('image-1')
      }
    });

    clearAlbumImageMetadataCache('/albums/refresh-cache');

    const firstPage = await getAlbumImagesPage('/albums/refresh-cache');
    expect(firstPage.totalCount).toBe(1);

    mockFs.restore();
    mockFs = createFsMock({
      '/albums/refresh-cache': {
        '1.jpg': Buffer.from('image-1'),
        '2.jpg': Buffer.from('image-2')
      }
    });

    const stalePage = await getAlbumImagesPage('/albums/refresh-cache');
    expect(stalePage.totalCount).toBe(1);

    const freshPage = await getAlbumImagesPage('/albums/refresh-cache', { forceRefresh: true });
    expect(freshPage.totalCount).toBe(2);
    expect(freshPage.images.map((image) => image.name)).toEqual(['1.jpg', '2.jpg']);
  });

  test('getAlbumImagesPage filters by search query before pagination', async () => {
    mockFs = createFsMock({
      '/albums/search': {
        'cat-a.jpg': Buffer.from('cat-a'),
        'dog-b.jpg': Buffer.from('dog-b'),
        'cat-c.jpg': Buffer.from('cat-c')
      }
    });

    clearAlbumImageMetadataCache('/albums/search');

    const page = await getAlbumImagesPage('/albums/search', {
      offset: 0,
      limit: 1,
      searchQuery: 'cat'
    });

    expect(page.totalCount).toBe(2);
    expect(page.images).toHaveLength(1);
    expect(page.images[0].name).toBe('cat-a.jpg');
    expect(page.hasMore).toBe(true);
  });

  test('getAlbumImagesPage locates page containing target image', async () => {
    mockFs = createFsMock({
      '/albums/locate': {
        '1.jpg': Buffer.from('image-1'),
        '2.jpg': Buffer.from('image-2'),
        '3.jpg': Buffer.from('image-3')
      }
    });

    clearAlbumImageMetadataCache('/albums/locate');

    const page = await getAlbumImagesPage('/albums/locate', {
      offset: 0,
      limit: 2,
      locatePath: path.join('/albums/locate', '3.jpg')
    });

    expect(page.globalIndex).toBe(2);
    expect(page.offset).toBe(2);
    expect(page.images.map((image) => image.name)).toEqual(['3.jpg']);
  });
});
