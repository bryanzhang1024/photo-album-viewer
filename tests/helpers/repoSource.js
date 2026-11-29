const fs = require('node:fs');
const { createRequire } = require('node:module');
const path = require('node:path');
// Reuse Jest's existing Babel toolchain; no scanner or parser dependency is added.
const { traverse } = require('@babel/core');
const { parse } = createRequire(require.resolve('@babel/core'))('@babel/parser');

const ROOT = path.resolve(__dirname, '../..');

function sourceFiles(directory) {
  return fs.readdirSync(path.join(ROOT, directory), { withFileTypes: true }).flatMap((entry) => {
    const file = path.join(directory, entry.name);
    if (entry.isDirectory()) return sourceFiles(file);
    return /\.jsx?$/.test(file) ? [file] : [];
  });
}

function visitSource(file, visitors) {
  const filename = path.join(ROOT, file);
  const ast = parse(fs.readFileSync(filename, 'utf8'), {
    sourceFilename: file,
    sourceType: 'unambiguous',
    plugins: ['jsx']
  });
  traverse(ast, visitors);
}

function resolveSource(files, importer, specifier) {
  if (!specifier.startsWith('.')) return undefined;
  const target = path.join(path.dirname(importer), specifier);
  return [target, `${target}.js`, `${target}.jsx`, path.join(target, 'index.js'), path.join(target, 'index.jsx')]
    .find((candidate) => files.has(candidate));
}

module.exports = { ROOT, sourceFiles, visitSource, resolveSource };
