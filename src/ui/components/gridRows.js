/** The grid starts the second section on a new row, even when the first ends mid-row. */
export function gridRows(count, columns, sectionIndex) {
  const boundary = Number.isInteger(sectionIndex) && sectionIndex >= 0 && sectionIndex < count ? sectionIndex : null;
  const splitRows = boundary === null ? 0 : Math.ceil(boundary / columns);
  const rows = boundary === null ? Math.ceil(count / columns) : splitRows + Math.ceil((count - boundary) / columns);
  const rowStart = row => boundary !== null && row >= splitRows ? boundary + (row - splitRows) * columns : row * columns;
  const rowForIndex = index => boundary !== null && index >= boundary
    ? splitRows + Math.floor((index - boundary) / columns) : Math.floor(index / columns);
  const rowEnd = row => Math.min(rowStart(row) + columns, boundary !== null && row < splitRows ? boundary : count);
  return { boundary, splitRows, rows, rowStart, rowEnd, rowForIndex };
}
