import React from 'react';

/** 底栏只播报即时反馈，不重复页头或帮助内容。 */
export default function StatusBar({ children }) {
  return children ? <footer className="statusbar" role="contentinfo"><span role="status">{children}</span></footer> : null;
}
