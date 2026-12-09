import { useLayoutEffect, useRef, useState } from 'react';
import { interpretQuery } from '../../common/search-query';

const SEARCH_DELAY = 160;

export default function useSearchDraft(visit, activeTabId, query, commit, blocked) {
  const [draft, setDraft] = useState(query);
  const composing = useRef(false);
  const timer = useRef(null);

  const stopEditing = () => {
    clearTimeout(timer.current);
    composing.current = false;
    setDraft(query);
  };
  useLayoutEffect(() => {
    stopEditing();
    return () => clearTimeout(timer.current);
    // A timer commits its own draft. Only a visit or overlay transition replaces it.
  }, [visit, activeTabId, blocked]);

  const apply = value => {
    clearTimeout(timer.current);
    const next = interpretQuery(value).key ? value : '';
    if (next !== value) setDraft(next);
    if (next !== query) {
      window.dispatchEvent(new Event('pav:capture-scroll'));
      commit(next);
    }
  };

  const edit = value => {
    setDraft(value);
    clearTimeout(timer.current);
    if (composing.current || blocked) return;
    if (!value) apply('');
    else timer.current = setTimeout(() => apply(value), SEARCH_DELAY);
  };

  return {
    draft,
    composing,
    stopEditing,
    change: event => edit(event.currentTarget.value),
    compositionStart: () => {
      composing.current = true;
      clearTimeout(timer.current);
    },
    compositionEnd: event => {
      if (!composing.current) return;
      composing.current = false;
      edit(event.currentTarget.value);
    },
    clear: () => {
      composing.current = false;
      setDraft('');
      apply('');
    }
  };
}
