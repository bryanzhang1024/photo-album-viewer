/** @jest-environment node */

const {
  createFolderLaunchTarget,
  createNavigationTargetForSource
} = require('../../../src/main/services/ComputerRootNavigationService');

const SOURCE_ID = 'src_11111111-1111-4111-8111-111111111111';

const createSource = (overrides = {}) => ({
  schemaVersion: 1,
  sourceId: SOURCE_ID,
  label: '电脑',
  rootPath: '/',
  sourceGeneration: 1,
  ...overrides
});

describe('ComputerRootNavigationService', () => {
  test('launches --folder at the registered folder itself without authorizing ancestors', async () => {
    const folder = '/Volumes/Photos/Private Album';
    const sourceRootService = {
      saveSourceRoot: jest.fn().mockResolvedValue({ source: createSource({ rootPath: folder }) })
    };
    const registerApprovedRoot = jest.fn().mockResolvedValue(true);
    await expect(createFolderLaunchTarget(folder, { sourceRootService, registerApprovedRoot }))
      .resolves.toMatchObject({ sourceId: SOURCE_ID, relativePath: '', viewMode: 'browse' });
    expect(registerApprovedRoot.mock.calls).toEqual([
      [folder, { directoryOnly: true, validateOnly: true }],
      [folder, { directoryOnly: true, owner: `source:${SOURCE_ID}` }]
    ]);
    expect(sourceRootService.saveSourceRoot.mock.calls)
      .toEqual([[{ sourceId: null, rootPath: folder, label: null }]]);
  });

  test('does not create a source for a folder that could not be approved', async () => {
    const sourceRootService = { saveSourceRoot: jest.fn() };
    await expect(createFolderLaunchTarget('/', {
      sourceRootService,
      registerApprovedRoot: async () => false
    })).resolves.toBeNull();
    expect(sourceRootService.saveSourceRoot).not.toHaveBeenCalled();
  });

  test('creates a launch target with spaces, Chinese text and an initial image', () => {
    expect(createNavigationTargetForSource(createSource(), {
      absolutePath: '/Volumes/1TB/Collection/600-Cos Weibo/旅行',
      viewMode: 'photoSet',
      initialMediaAbsolutePath: '/Volumes/1TB/Collection/600-Cos Weibo/旅行/001 张.jpg'
    })).toEqual({
      sourceId: SOURCE_ID,
      relativePath: 'Volumes/1TB/Collection/600-Cos Weibo/旅行',
      viewMode: 'photoSet',
      initialMediaRelativePath: 'Volumes/1TB/Collection/600-Cos Weibo/旅行/001 张.jpg'
    });
  });
});
