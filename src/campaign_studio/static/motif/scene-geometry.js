/* Shared scene geometry. Bounds, rather than alpha sampling, own selection. */
(function (scope) {
  "use strict";
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
  function hitTest(point, blocks, logo) {
    for (const id of ["cta", "message", "logo"]) {
      const bounds = id === "logo" ? logo : blocks[id]?.bounds;
      if (
        bounds &&
        point.x >= bounds[0] &&
        point.y >= bounds[1] &&
        point.x <= bounds[2] &&
        point.y <= bounds[3]
      )
        return id;
    }
    return "framing";
  }
  function move(start, dx, dy, size) {
    const [left, top, right, bottom] = start.bounds;
    const mx = clamp(dx, -left, size.width - right);
    const my = clamp(dy, -top, size.height - bottom);
    const limited = Math.abs(mx - dx) > 0.01 || Math.abs(my - dy) > 0.01;
    dx = mx;
    dy = my;
    return {
      ...start,
      limited,
      bounds: [left + dx, top + dy, right + dx, bottom + dy],
      placement: {
        ...start.placement,
        left: clamp(start.placement.left + dx / size.width, 0, 1),
        top: clamp(start.placement.top + dy / size.height, 0, 1),
      },
    };
  }
  function resize(start, corner, dx, dy, size, keyboard = false) {
    const [left, top, right, bottom] = start.bounds,
      width = right - left,
      height = bottom - top;
    const sx = corner.endsWith("e") ? 1 : -1,
      sy = corner.startsWith("s") ? 1 : -1;
    const x = sx > 0 ? left : right,
      y = sy > 0 ? top : bottom;
    const max = Math.min(
      (sx > 0 ? size.width - x : x) / Math.max(1, width),
      (sy > 0 ? size.height - y : y) / Math.max(1, height),
    );
    const requested =
      1 +
      (sx * dx * width + sy * dy * height) /
        Math.max(1, width * width + height * height);
    let scale = clamp(
      requested,
      Math.min(1, 24 / Math.max(width, height)),
      max,
    );
    const placement = { ...start.placement };
    if (start.id !== "logo") {
      const font = placement.font_size;
      const next = Math.max(
        1,
        Math.min(
          65535,
          Math.floor(font * max),
          Math.round(keyboard ? font + sx * dx + sy * dy : font * scale),
        ),
      );
      scale = next / font;
      placement.font_size = next;
    }
    placement.left = clamp(
      (x + (placement.left * size.width - x) * scale) / size.width,
      0,
      1,
    );
    placement.top = clamp(
      (y + (placement.top * size.height - y) * scale) / size.height,
      0,
      1,
    );
    placement.width = clamp(placement.width * scale, 0.0001, 1);
    return {
      ...start,
      placement,
      limited: requested > max + 0.0001,
      bounds: [
        x + (left - x) * scale,
        y + (top - y) * scale,
        x + (right - x) * scale,
        y + (bottom - y) * scale,
      ],
    };
  }
  // All rectangles are in screen pixels, independent of export coordinates.
  function labelPosition(frame, size, canvas, obstacles) {
    const gap = 7, {width, height} = size;
    const x = clamp(frame.left, 0, canvas.width - width);
    const y = clamp(frame.top, 0, canvas.height - height);
    const above = frame.top - gap - height, below = frame.top + frame.height + gap;
    const end = clamp(frame.left + frame.width - width, 0, canvas.width - width);
    for (const [left, top] of [
      [x, above], [x, below], [end, above], [end, below],
      [frame.left + frame.width + gap, y], [frame.left - gap - width, y],
    ]) {
      if (left < 0 || top < 0 || left + width > canvas.width || top + height > canvas.height) continue;
      if (obstacles.some(box => box && left < box.left + box.width + gap &&
          left + width + gap > box.left && top < box.top + box.height + gap &&
          top + height + gap > box.top)) continue;
      return { left: left - frame.left, top: top - frame.top };
    }
    return null;
  }
  // Match the Campaign hint. Only count opaque strokes, never the padding.
  function lowContrast(photo, ink) {
    const brightness = (p, i) => Math.round(.299 * p[i] + .587 * p[i + 1] + .114 * p[i + 2]);
    let close = 0, count = 0;
    for (let i = 0; i < ink.length; i += 4) {
      if (ink[i + 3] < 128 || photo[i + 3] < 128) continue;
      if (Math.abs(brightness(photo, i) - brightness(ink, i)) <= 40) close++;
      count++;
    }
    return close * 2 > count;
  }
  // Both masks sample the same output rectangle. Whitespace inside a
  // multi-line bounding box and faint antialiasing can overlap harmlessly.
  function inkOverlaps(headline, cta) {
    for (let i = 3; i < cta.length; i += 4)
      if (headline[i] >= 128 && cta[i] >= 128) return true;
    return false;
  }
  scope.MotifSceneGeometry = { hitTest, move, resize, labelPosition, lowContrast, inkOverlaps };
  if (typeof module !== "undefined") module.exports = scope.MotifSceneGeometry;
})(typeof window === "undefined" ? globalThis : window);
