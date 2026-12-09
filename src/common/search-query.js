// Cache and compare the words, not the user's editable spelling or word order.
function normalizeSearchText(value) {
  if (typeof value !== 'string') return '';
  // Fold Unicode case variants that lowercase alone leaves distinct (ß, final sigma,
  // Greek iota subscripts). Dotless i must stay distinct in default, non-Turkic folding.
  return value.normalize('NFKC').toLowerCase()
    .replace(/(?![a-zı])\p{Lowercase}/gu, letter => letter.toUpperCase().toLowerCase())
    .normalize('NFKC').replace(/[\s\p{White_Space}]+/gu, ' ').trim();
}

function interpretQuery(value) {
  const words = [...new Set(normalizeSearchText(value).split(' ').filter(Boolean))].sort();
  return { words, key: words.join(' ') };
}

function matchesQuery(query, fields) {
  if (!query.words.length) return true;
  const normalized = fields.map(normalizeSearchText);
  return query.words.every(word => normalized.some(field => field.includes(word)));
}

module.exports = { interpretQuery, matchesQuery };
