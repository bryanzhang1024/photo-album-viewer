const {
  createNavigationTargetFromAbsolutePath
} = require('../../common/navigation-target');

async function createFolderLaunchTarget(folderPath, { sourceRootService, registerApprovedRoot }) {
  // --folder grants access to this folder, not to its ancestors.
  if (!await registerApprovedRoot(folderPath, { directoryOnly: true, validateOnly: true })) return null;
  const { source } = await sourceRootService.saveSourceRoot({
    sourceId: null,
    rootPath: folderPath,
    label: null
  });
  if (!await registerApprovedRoot(source.rootPath, { directoryOnly: true, owner: `source:${source.sourceId}` })) return null;
  return createNavigationTargetForSource(source, { absolutePath: folderPath });
}

function createNavigationTargetForSource(source, {
  absolutePath,
  viewMode = 'browse',
  initialMediaAbsolutePath = null
}) {
  return createNavigationTargetFromAbsolutePath(source, {
    absolutePath,
    viewMode,
    initialMediaAbsolutePath
  });
}

module.exports = {
  createNavigationTargetForSource,
  createFolderLaunchTarget
};
