/** @jest-environment node */

const fs = require('node:fs');
const path = require('node:path');
const { ROOT, sourceFiles, visitSource } = require('../../helpers/repoSource');
const { SHORTCUTS, HELP_GROUPS, helpRowsFor } = require('../../../src/ui/data/shortcuts');

// Grandfathered renderer accesses. This is an upper bound, not a list to keep full.
const legacyAccess = {
  electronAPI: new Set([
    'App.jsx', 'components/ImageViewer.jsx',
    'features/folder/FolderPage.jsx', 'features/settings/SettingsPage.jsx', 'shell/Toolbar.jsx'
  ]),
  localStorage: new Set([
    'App.jsx', 'features/cos/useCosPrefs.js', 'features/favorites/FavoritesPage.jsx',
    'features/folder/FolderPage.jsx', 'hooks/useTabSession.js'
  ])
};

let syncDialogs;
let boundaryViolations;
beforeAll(() => {
  syncDialogs = new Set();
  boundaryViolations = new Set();
  for (const file of sourceFiles('src/ui')) {
    const relative = path.relative('src/ui', file);
    visitSource(file, {
      'MemberExpression|OptionalMemberExpression'({ node }) {
        if (!['window', 'globalThis'].includes(node.object.name)) return;
        const member = node.computed ? node.property.value : node.property.name;
        if (['alert', 'confirm', 'prompt'].includes(member)) syncDialogs.add(file);
        if (!relative.startsWith('data/') && legacyAccess[member] instanceof Set && !legacyAccess[member].has(relative)) {
          boundaryViolations.add(`${relative}: window.${member}`);
        }
      }
    });
  }
});

test('production renderer does not use synchronous browser dialogs', () => {
  expect([...syncDialogs]).toEqual([]);
});

test('no new renderer files bypass the data layer', () => {
  expect([...boundaryViolations]).toEqual([]);
});

test('browse and viewer help both show Del / ⌘⌫ for trash', () => {
  for (const shortcut of [SHORTCUTS.trash, SHORTCUTS.viewerTrash]) {
    expect(shortcut.keys).toBe('Del / ⌘⌫');
    expect(HELP_GROUPS.flatMap(helpRowsFor)).toContain(shortcut);
  }
});

function luminance(hex) {
  const channels = hex.match(/[a-f0-9]{2}/gi).map(value => {
    const srgb = parseInt(value, 16) / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

test('both theme roots define their core semantic pairs with at least 4.5:1 contrast', () => {
  const css = fs.readFileSync(path.join(ROOT, 'src/ui/design/tokens.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  const pairs = [
    ['text', 'panel-strong'], ['text', 'bg'], ['text', 'card'],
    ['text-dim', 'panel-strong'], ['text-dim', 'bg'], ['text-dim', 'card'],
    ['text-dimmer', 'card'], ['on-accent', 'accent-fill'],
    ['danger', 'danger-soft'], ['warning', 'warning-soft'], ['success', 'success-soft']
  ];
  for (const [theme, root] of [
    ['dark', /^:root\s*\{([^}]+)\}/m],
    ['light', /^:root\[data-theme=['"]light['"]\]\s*\{([^}]+)\}/m]
  ]) {
    const block = css.match(root)?.[1] || '';
    const color = name => block.match(new RegExp(`^\\s*--${name}\\s*:\\s*(#[0-9a-f]{6})\\s*;`, 'im'))?.[1];
    for (const [foreground, background] of pairs) {
      const colors = [color(foreground), color(background)];
      expect({ theme, foreground, background, colors }).toEqual(expect.objectContaining({
        colors: [expect.any(String), expect.any(String)]
      }));
      const [darker, lighter] = colors.map(luminance).sort((left, right) => left - right);
      const contrast = (lighter + 0.05) / (darker + 0.05);
      expect({ theme, foreground, background, passes: contrast >= 4.5 }).toEqual({
        theme, foreground, background, passes: true
      });
    }
  }
});
