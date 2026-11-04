import { useContext } from 'react';
import { ScrollMemoryContext } from '../../hooks/useScrollMemory';
/** Keep each sorting/filter/source variant inside its existing tab/page memory. */
export default function useCosListMemory(key) {
  const parent = useContext(ScrollMemoryContext);
  if (!parent) return null;
  if (!parent.variants) parent.variants = {};
  if (!parent.variants[key]) parent.variants[key] = {};
  parent.variants[key].onChange = parent.onChange;
  return parent.variants[key];
}
