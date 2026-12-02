export const POSE_FIT = { mode: 'fit', scale: 1, x: 0, y: 0 };

export function pageGeometry(size, viewport, rotation, pose, pixelRatio) {
  const swapped = Math.abs(rotation % 180) === 90;
  const width = (swapped ? size?.height : size?.width) || viewport.width;
  const height = (swapped ? size?.width : size?.height) || viewport.height;
  const fit = width && height && viewport.width && viewport.height
    ? Math.min(viewport.width / width, viewport.height / height) * pixelRatio
    : 1;
  const scale = pose.mode === 'fit' ? fit : pose.scale;
  const cssScale = scale / pixelRatio;
  const maxX = Math.max(0, (width * cssScale - viewport.width) / 2);
  const maxY = Math.max(0, (height * cssScale - viewport.height) / 2);
  const clamp = (value, max) => Math.max(-max, Math.min(max, value));
  const x = clamp(pose.x, maxX);
  const y = clamp(pose.y, maxY);
  return {
    fit, scale, x, y,
    style: {
      width: size ? size.width * cssScale : '100%',
      height: size ? size.height * cssScale : '100%',
      transform: `translate(${x}px, ${y}px) rotate(${rotation}deg)`
    }
  };
}

export function zoomAt(geometry, scale, point, mode = 'custom') {
  const factor = scale / geometry.scale;
  return {
    mode, scale,
    x: point.x - (point.x - geometry.x) * factor,
    y: point.y - (point.y - geometry.y) * factor
  };
}
