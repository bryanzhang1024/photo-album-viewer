/** @jest-environment node */

const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../../../package.json');
const { ROOT, sourceFiles, visitSource, resolveSource } = require('../../helpers/repoSource');

const imports = new Map();

function moduleSpecifier(node) {
  if (node?.type === 'StringLiteral') return node.value;
  if (node?.type === 'TemplateLiteral' && node.expressions.length === 0) {
    return node.quasis[0].value.cooked;
  }
  // Main and Favorites also use require(path.join(__dirname, 'literal', ...)).
  if (node?.type === 'CallExpression' && node.callee.object?.name === 'path'
    && ['join', 'resolve'].includes(node.callee.property?.name)
    && node.arguments[0]?.name === '__dirname'
    && node.arguments.slice(1).every((part) => part.type === 'StringLiteral' && !path.isAbsolute(part.value))) {
    return './' + path.join(...node.arguments.slice(1).map((part) => part.value));
  }
}

beforeAll(() => {
  for (const file of sourceFiles('src')) {
    const specifiers = [];
    imports.set(file, specifiers);
    const add = (node) => {
      const specifier = moduleSpecifier(node);
      if (specifier) specifiers.push(specifier);
    };
    visitSource(file, {
      'ImportDeclaration|ExportNamedDeclaration|ExportAllDeclaration|ImportExpression'({ node }) {
        add(node.source);
      },
      CallExpression({ node, scope }) {
        if (node.callee.type === 'Import'
          || (node.callee.name === 'require' && !scope.getBinding('require'))) {
          add(node.arguments[0]);
        }
      }
    });
  }
});

test('npm scripts point to existing local files', () => {
  const missing = [];
  const explicitPath = /^(?:\.\/|(?:scripts|tests)\/)[^/]/;
  const fileArgument = /^[\w./-]+\.(?:[cm]?[jt]sx?|json|ya?ml|toml|sh|py)$/;
  for (const [name, command] of Object.entries(manifest.scripts)) {
    // Check explicit paths, including quoted paths and --option=path, not URLs or globs.
    for (const [, doubleQuoted, singleQuoted, bare] of command.matchAll(/"([^"]*)"|'([^']*)'|([^\s"'=;&|<>]+)/g)) {
      const word = doubleQuoted ?? singleQuoted ?? bare;
      // Quoted nested commands (e.g. concurrently) can also contain file arguments.
      const targets = explicitPath.test(word) ? [word] : word.split(/[\s=;&|<>]+/);
      for (const target of targets) {
        if (/[*?\[\]${}]/.test(target) || !(explicitPath.test(target) || fileArgument.test(target))) continue;
        const relative = path.normalize(target);
        if (path.isAbsolute(relative) || relative.startsWith('../')) continue;
        const stat = fs.statSync(path.join(ROOT, relative), { throwIfNoEntry: false });
        if (stat?.isFile() || (stat?.isDirectory() && !path.extname(relative))) continue;
        missing.push(`${name}: ${target}`);
      }
    }
  }
  expect([...new Set(missing)]).toEqual([]);
});

test('source modules have no static relative import or require cycles', () => {
  const completed = new Set();
  const active = new Set();
  const cycles = [];

  function visit(file) {
    if (active.has(file)) {
      const trail = [...active];
      cycles.push([...trail.slice(trail.indexOf(file)), file].join(' -> '));
      return;
    }
    if (completed.has(file)) return;

    active.add(file);
    for (const specifier of imports.get(file)) {
      const dependency = resolveSource(imports, file, specifier);
      if (dependency) visit(dependency);
    }
    active.delete(file);
    completed.add(file);
  }

  for (const file of imports.keys()) visit(file);
  expect(cycles).toEqual([]);
});

test('every production dependency is imported by source code', () => {
  const used = new Set();
  for (const specifiers of imports.values()) {
    for (const specifier of specifiers) {
      const segments = specifier.split('/');
      used.add(segments.slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
    }
  }
  const unused = Object.keys(manifest.dependencies).filter((dependency) => !used.has(dependency));
  expect(unused).toEqual([]);
});
