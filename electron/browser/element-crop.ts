/**
 * 元素截图的取帧换算（纯函数，便于单测）。
 *
 * 页面里 picker 给出的 `clip` 是元素 `getBoundingClientRect()` 的**页面 CSS 像素**，
 * 附带当时的 `innerWidth/innerHeight`。主进程拿到的是整帧位图，实际像素尺寸可能是：
 * - Retina 2x
 * - Windows 125% / 150% 小数缩放
 * - 自由尺寸下（CSS 视口按 DIP 计，但原生 surface 按宿主 backing scale 分配）
 *
 * 所以不能只拿 `getZoomFactor()` 去乘 CSS rect，而要用「实际帧宽高 / CSS 视口宽高」
 * 的比例换算；边界向外取整（floor 左/上、ceil 右/下）避免缺边，超出帧的部分裁掉，
 * 完全不可见时返回 null（即 spec 的 `clip_out_of_view`）。
 */

export interface ElementClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ElementViewport {
  width: number;
  height: number;
}

export interface FrameSize {
  width: number;
  height: number;
}

export function computeElementCrop(
  clip: ElementClip,
  viewport: ElementViewport,
  frame: FrameSize
): ElementClip | null {
  if (
    !Number.isFinite(clip.x) ||
    !Number.isFinite(clip.y) ||
    !Number.isFinite(clip.width) ||
    !Number.isFinite(clip.height) ||
    !(viewport.width > 0) ||
    !(viewport.height > 0) ||
    !(frame.width > 0) ||
    !(frame.height > 0) ||
    clip.width <= 0 ||
    clip.height <= 0
  ) {
    return null;
  }

  // 页面视口与帧的像素比（分别算，兼容非等比/取整误差）
  const scaleX = frame.width / viewport.width;
  const scaleY = frame.height / viewport.height;

  // 先把与视口相交的部分裁出来（完全不可见 → null）
  const visibleLeft = Math.max(0, clip.x);
  const visibleTop = Math.max(0, clip.y);
  const visibleRight = Math.min(viewport.width, clip.x + clip.width);
  const visibleBottom = Math.min(viewport.height, clip.y + clip.height);
  if (visibleRight <= visibleLeft || visibleBottom <= visibleTop) return null;

  // 向外取整（整像素边界），再夹到帧尺寸内
  const left = Math.max(0, Math.floor(visibleLeft * scaleX));
  const top = Math.max(0, Math.floor(visibleTop * scaleY));
  const right = Math.min(frame.width, Math.ceil(visibleRight * scaleX));
  const bottom = Math.min(frame.height, Math.ceil(visibleBottom * scaleY));
  if (right <= left || bottom <= top) return null;

  return { x: left, y: top, width: right - left, height: bottom - top };
}
