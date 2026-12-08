/** SIQI component tokens mapped to the current canvas, including portal surfaces. */
export const pluginTheme = {
  node: { panel: 'var(--canvas-node-bg)', fill: 'var(--canvas-node-bg)', text: 'rgb(var(--text-rgb))', muted: 'rgb(var(--text-muted-rgb))', edge: 'var(--line)' },
  toolbar: { itemHover: 'var(--hover)', activeText: 'rgb(var(--text-rgb))', background: 'var(--canvas-node-menu-bg)', border: 'var(--line)' },
  accent: { primary: 'var(--primary-bg)', onPrimary: 'var(--primary-fg)', primarySoft: 'var(--hover)' },
  canvas: { background: 'var(--canvas-bg)' },
};
export type CanvasTheme = typeof pluginTheme;
