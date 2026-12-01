import React from 'react';
import HeaderPopover from '../../components/HeaderPopover';
import { defaultSortDirection } from '../../data/prefs';

export default function PersonSetSort({ fields, sort, onSortChange, orderInfo, sequenceId, onSourceChange }) {
  const bySource = sort.field === 'sourceOrder';
  const sources = orderInfo?.sources || [];
  const selected = sequenceId || orderInfo?.sequenceId || '';
  const label = bySource ? '来源编号' : fields.find(field => field.key === sort.field)?.label;
  const noneKnown = bySource && orderInfo?.knownCount === 0;

  return (
    <HeaderPopover label={`排序：${label || '名称'}${noneKnown ? '（按名称）' : ''}`}>
      <label className="cos-sort-row">
        排序方式
        <select className="ctrl-select" value={sort.field} onChange={(event) => {
          const field = event.target.value;
          onSortChange({ field, direction: defaultSortDirection(field) });
        }}>
          <option value="sourceOrder">来源编号</option>
          {fields.map(field => <option key={field.key} value={field.key}>{field.label}</option>)}
        </select>
      </label>
      {bySource && (sources.length > 0 || selected) ? (
        <label className="cos-sort-row">
          编号来源
          <select className="ctrl-select" value={selected} onChange={event => onSourceChange(event.target.value)}>
            {selected && !sources.some(source => source.id === selected) ? <option value={selected}>当前来源无可用编号</option> : null}
            {sources.map(source => <option key={source.id} value={source.id}>{source.label} · {source.count} 套</option>)}
          </select>
        </label>
      ) : null}
      <label className="cos-sort-row">
        排列方向
        <select className="ctrl-select" value={sort.direction} onChange={event => onSortChange({ ...sort, direction: event.target.value })}>
          <option value="asc">{bySource ? '编号从小到大' : '升序'}</option>
          <option value="desc">{bySource ? '编号从大到小' : '降序'}</option>
        </select>
      </label>
      {bySource ? <p>按来源编号，非首发日期。</p> : null}
      {noneKnown ? <p>暂无可用编号，当前按名称排列。</p> : null}
    </HeaderPopover>
  );
}
