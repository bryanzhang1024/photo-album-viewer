const fs = require('fs');
const os = require('os');
const path = require('path');
const React = require('react');
const { act, fireEvent, render, screen } = require('@testing-library/react');
const { CosLibraryService } = require('../../src/main/services/CosLibraryService');
const { CosCatalogService } = require('../../src/main/services/CosCatalogService');
const VirtualGrid = require('../../src/ui/components/VirtualGrid').default;
const { ScrollMemoryContext } = require('../../src/ui/hooks/useScrollMemory');

function snapshotSet(id, overrides = {}) {
  return {
    id,
    displayName: 'Same Name',
    cosers: ['Alice'],
    kinds: ['sets'],
    locations: [{ rootId: 'root-a', relativePath: id }],
    media: { rootId: 'root-a', paths: [`${id}/cover.jpg`] },
    ...overrides
  };
}

async function withOfflineLibrary(run) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-batch3-cos-'));
  const configPath = path.join(dir, 'roots.json');
  const cachePath = path.join(dir, 'catalog.json');
  const create = () => new CosLibraryService({ configPath, cachePath });
  const writeCache = (cache) => fs.writeFileSync(cachePath, JSON.stringify(cache));
  const catalog = { version: 3, sets: [snapshotSet('set-a')] };
  try {
    fs.writeFileSync(configPath, JSON.stringify({
      version: 1,
      roots: [{ id: 'root-a', path: path.join(dir, 'unmounted') }]
    }));
    await run({ create, writeCache, cachePath, catalog });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

afterEach(() => jest.restoreAllMocks());

test('Cos saves only per-root snapshots and reloads them without the disk being online', async () => {
  await withOfflineLibrary(async ({ create, writeCache, cachePath, catalog }) => {
    writeCache({
      version: 2, createdAt: 123, rootCatalogs: { 'root-a': catalog },
      catalog: { version: 3, sets: [snapshotSet('stale-copy')] }
    });
    const service = create();
    await service.initialize();
    expect(service.listSets().items.map(({ id }) => id)).toEqual(['set-a']);
    await service.saveCache();

    const saved = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    expect(saved).not.toHaveProperty('catalog');
    expect(saved.rootCatalogs).toEqual({ 'root-a': catalog });
    const reopened = create();
    await reopened.initialize();
    expect(reopened.listSets()).toEqual(service.listSets());
    expect(reopened.getStatus()).toMatchObject({ cached: true, lastIndexedAt: 123 });
  });
});

test.each([1, 2])('Cos reloads legacy version %i with only the merged catalog', async (version) => {
  await withOfflineLibrary(async ({ create, writeCache, catalog }) => {
    writeCache({ version, catalog });
    const service = create();
    await service.initialize();
    expect(service.getSet('set-a')).toMatchObject({ id: 'set-a', imageCount: 1, status: 'offline' });
  });
});

test('Cos pages preserve ties and offline DTOs, converting only the requested records and reusing the sort', () => {
  const catalog = new CosCatalogService();
  const sets = [snapshotSet('set-3'), snapshotSet('set-2'), snapshotSet('set-1'), snapshotSet('excluded', { displayName: 'Other' })];
  catalog.importSnapshot({ version: 3, sets });
  const query = { query: ' SAME ', kind: 'sets', sortDirection: 'desc' };
  const full = catalog.listSets({ ...query, limit: 100 });
  expect(full.items.map(({ id, status }) => [id, status])).toEqual([
    ['set-3', 'offline'], ['set-2', 'offline'], ['set-1', 'offline']
  ]);

  const dto = jest.spyOn(catalog, 'toSetDto');
  const sort = jest.spyOn(catalog, 'orderedSets');
  for (const [offset, expected] of full.items.entries()) {
    expect(catalog.listSets({ ...query, offset, limit: 1 })).toEqual({
      items: [expected], total: 3, offset, limit: 1
    });
  }
  expect(catalog.listSets({ ...query, offset: 3, limit: 1 }).items).toEqual([]);
  expect(dto.mock.calls.map(([record]) => record.id)).toEqual(['set-3', 'set-2', 'set-1']);
  expect(sort).not.toHaveBeenCalled();

  catalog.importSnapshot({ version: 3, sets: [snapshotSet('set-4'), ...sets] });
  expect(catalog.listSets({ ...query, limit: 1 }).items[0].id).toBe('set-4');
  expect(sort).toHaveBeenCalledTimes(1);
});

test('Cos source order refreshes after person data changes and reports counts for the whole result', () => {
  const catalog = new CosCatalogService();
  catalog.importSnapshot({ version: 3, sets: ['set-1', 'set-2', 'set-3'].map(id => snapshotSet(id)) });
  const options = { sortBy: 'sourceOrder', limit: 1 };
  const personData = (ids) => ({
    order: {
      sources: [{ sequence_id: 'seq' }],
      sets: ids.map((id, index) => ({
        id, positions: [{ sequence_id: 'seq', position_number: index + 1, status: 'verified' }]
      }))
    }
  });
  catalog.setPersonData(personData(['set-2', 'set-1']));
  expect(catalog.listSets(options)).toMatchObject({
    items: [{ id: 'set-2', sourceOrder: 1, hasOtherSourceOrder: true }],
    orderInfo: { sequenceId: 'seq', knownCount: 2, unknownCount: 1, globalUnknownCount: 1 }
  });
  expect(catalog.listSets({ ...options, offset: 2 }).items).toMatchObject([
    { id: 'set-3', sourceOrder: null, hasOtherSourceOrder: false }
  ]);

  catalog.setPersonData(personData(['set-1', 'set-3']));
  expect(catalog.listSets(options).items[0].id).toBe('set-1');
});

test('Cos re-sorts by image count after an in-place media removal', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pav-batch3-delete-'));
  try {
    const location = { id: 'root-a', path: dir, status: 'online' };
    const service = new CosLibraryService({
      configPath: path.join(dir, 'roots.json'), cachePath: path.join(dir, 'cache.json')
    });
    service.catalog.importSnapshot({ version: 3, sets: [snapshotSet('set-1'), snapshotSet('set-2')] }, [location]);
    const options = { sortBy: 'imageCount', sortDirection: 'desc', limit: 1 };
    expect(service.listSets(options).items[0].id).toBe('set-2');
    expect(service.invalidateMediaPath(path.join(dir, 'set-2', 'cover.jpg'))).toBe(true);
    expect(service.listSets(options).items[0].id).toBe('set-1');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Cos sort cache keeps recent queries and evicts the least recently used one', () => {
  const catalog = new CosCatalogService();
  catalog.importSnapshot({ version: 3, sets: [snapshotSet('set-1')] });
  const sort = jest.spyOn(catalog, 'orderedSets');
  for (let index = 0; index < 32; index += 1) catalog.listSets({ query: String(index) });
  catalog.listSets({ query: '0' });
  catalog.listSets({ query: '32' });

  sort.mockClear();
  catalog.listSets({ query: '0' });
  expect(sort).not.toHaveBeenCalled();
  catalog.listSets({ query: '1' });
  expect(sort).toHaveBeenCalledTimes(1);
});

const gridItems = Array.from({ length: 100 }, (_, index) => ({ key: String(index) }));
const renderGridItem = (item) => <span key={item.key}>{`Item ${item.key}`}</span>;

function measureGrid() {
  jest.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(400);
  jest.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(300);
  jest.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(14000);
}

test('VirtualGrid commits only the latest scroll position per frame and cancels a pending frame on unmount', () => {
  measureGrid();
  const commits = jest.fn();
  jest.useFakeTimers();
  const request = jest.spyOn(window, 'requestAnimationFrame');
  const cancel = jest.spyOn(window, 'cancelAnimationFrame');
  try {
    const { unmount } = render(
      <React.Profiler id="grid" onRender={commits}>
        <VirtualGrid items={gridItems} renderItem={renderGridItem} />
      </React.Profiler>
    );
    commits.mockClear();
    const grid = screen.getByLabelText('文件网格');
    fireEvent.scroll(grid, { target: { scrollTop: 300 } });
    fireEvent.scroll(grid, { target: { scrollTop: 900 } });
    fireEvent.scroll(grid, { target: { scrollTop: 2800 } });
    expect(commits).not.toHaveBeenCalled();
    expect(request).toHaveBeenCalledTimes(1);
    act(() => jest.advanceTimersByTime(16));
    expect(commits).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('Item 0')).not.toBeInTheDocument();
    expect(screen.getByText('Item 18')).toBeInTheDocument();

    fireEvent.scroll(grid, { target: { scrollTop: 3200 } });
    expect(request).toHaveBeenCalledTimes(2);
    unmount();
    expect(cancel).toHaveBeenCalledWith(request.mock.results[1].value);
    expect(jest.getTimerCount()).toBe(0);
  } finally {
    request.mockRestore();
    cancel.mockRestore();
    jest.useRealTimers();
  }
});

test('VirtualGrid restores the stored anchor and a queued scroll cannot override a programmatic jump', () => {
  measureGrid();
  jest.useFakeTimers();
  try {
    const memory = { grid: { anchor: '30', index: 30, offset: 0, count: 100 } };
    const gridAt = (scrollToIndex) => (
      <ScrollMemoryContext.Provider value={memory}>
        <VirtualGrid items={gridItems} renderItem={renderGridItem} scrollToIndex={scrollToIndex} />
      </ScrollMemoryContext.Provider>
    );
    const { rerender } = render(gridAt(null));
    expect(screen.getByText('Item 30')).toBeInTheDocument();

    fireEvent.scroll(screen.getByLabelText('文件网格'), { target: { scrollTop: 400 } });
    rerender(gridAt(60));
    expect(screen.getByText('Item 60')).toBeInTheDocument();
    act(() => jest.advanceTimersByTime(16));
    expect(screen.getByText('Item 60')).toBeInTheDocument();
    expect(screen.queryByText('Item 0')).not.toBeInTheDocument();
  } finally {
    jest.useRealTimers();
  }
});
