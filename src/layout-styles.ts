import classicStyles from './classic.css?inline';
import streamingStyles from './styles.css?inline';
import type { Layout } from './types';

// The two layouts restyle the same class names, so only one stylesheet is applied at a time.
// common.css (settings dialog, layout switch) is always applied and uses their variables.
const stylesheets: Record<Layout, string> = { classic: classicStyles, streaming: streamingStyles };

export function applyLayout(layout: Layout) {
  let style = document.getElementById('layout-styles');
  if (!style) {
    style = document.createElement('style');
    style.id = 'layout-styles';
    document.head.append(style);
  }
  if (style.dataset.layout !== layout) {
    style.textContent = stylesheets[layout];
    style.dataset.layout = layout;
  }
  document.documentElement.dataset.layout = layout;
}
