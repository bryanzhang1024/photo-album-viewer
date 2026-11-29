/** @jest-environment node */

const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../../../package.json');
const webpackConfig = require('../../../webpack.config');
const { ROOT, sourceFiles, visitSource, resolveSource } = require('../../helpers/repoSource');

const imports = new Map();
const normalizeEntry = (entry) => path.relative(ROOT, path.resolve(ROOT, entry)).split(path.sep).join('/');
const productionEntries = [
  normalizeEntry(manifest.main),
  'src/main/preload.js',
  normalizeEntry(typeof webpackConfig.entry === 'string' ? webpackConfig.entry : 'src/ui/index.jsx')
];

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

function scriptTargets(command) {
  // Preserve quoted arguments and shell boundaries so output destinations can
  // be skipped without losing the remaining command (including after 2>&1).
  const tokens = command.match(/\d*>\s*&(?:\d+|-)|(?:\d*|&)>>?[|&]?|&&|\|\||[;|&<]|(?:"[^"]*"|'[^']*'|[^\s"';&|<>])+/g) ?? [];
  const unquote = (word) => word.replace(/^(['"])(.*)\1$/, '$2');
  const targets = [];
  let commandName;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (/^(?:\d*|&)>/.test(token)) {
      if (!/^\d*>\s*&(?:\d+|-)$/.test(token)) index++;
      continue;
    }
    if (/^(?:[;&|]|&&|\|\|)$/.test(token)) {
      commandName = undefined;
      continue;
    }
    const word = unquote(token);
    if (!commandName && !/^\w+=/.test(word)) commandName = word;
    if (word === 'npm' && unquote(tokens[index + 1] ?? '') === 'run' && tokens[index + 2]) {
      targets.push({ script: unquote(tokens[index + 2]) });
      index += 2;
      continue;
    }
    const nestedCommand = commandName === 'concurrently'
      || (['sh', 'bash', 'zsh'].includes(commandName) && tokens[index - 1] === '-c');
    if (nestedCommand && word !== token) {
      targets.push(...scriptTargets(word));
      continue;
    }
    const input = unquote(word.replace(/^--[\w-]+=/, ''));
    targets.push({ input });
  }
  return targets;
}

test('npm scripts point to existing local inputs and npm run targets', () => {
  const missing = [];
  const explicitPath = /^(?:\.\/|(?:scripts|tests)\/)[^/]/;
  const fileArgument = /^[\w./-]+\.(?:[cm]?[jt]sx?|json|ya?ml|toml|sh|py)$/;
  for (const [name, command] of Object.entries(manifest.scripts)) {
    for (const { script, input } of scriptTargets(command)) {
      if (script !== undefined) {
        if (!Object.hasOwn(manifest.scripts, script)) missing.push(`${name}: npm run ${script}`);
        continue;
      }
      if (/[*?\[\]${}]/.test(input) || !(explicitPath.test(input) || fileArgument.test(input))) continue;
      const relative = path.normalize(input);
      if (path.isAbsolute(relative) || relative.startsWith('../')) continue;
      const stat = fs.statSync(path.join(ROOT, relative), { throwIfNoEntry: false });
      if (stat?.isFile() || (stat?.isDirectory() && !path.extname(relative))) continue;
      missing.push(`${name}: ${input}`);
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

test('every production dependency is imported by source reachable from a production entry', () => {
  const reachable = new Set(productionEntries);
  const used = new Set();
  for (const file of reachable) {
    for (const specifier of imports.get(file)) {
      if (specifier.startsWith('.')) {
        const dependency = resolveSource(imports, file, specifier);
        if (dependency) reachable.add(dependency);
        continue;
      }
      const segments = specifier.split('/');
      used.add(segments.slice(0, specifier.startsWith('@') ? 2 : 1).join('/'));
    }
  }
  const unused = Object.keys(manifest.dependencies).filter((dependency) => !used.has(dependency));
  expect(unused).toEqual([]);
});
