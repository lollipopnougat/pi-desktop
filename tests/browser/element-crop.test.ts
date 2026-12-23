import { describe, expect, it } from 'vitest';
import { computeElementCrop } from '../../electron/browser/element-crop';

describe('computeElementCrop（元素截图取帧换算）', () => {
  it('DPR=1 时按 CSS 像素裁到帧内', () => {
    expect(
      computeElementCrop(
        { x: 10, y: 20, width: 100, height: 40 },
        { width: 800, height: 600 },
        { width: 800, height: 600 }
      )
    ).toEqual({ x: 10, y: 20, width: 100, height: 40 });
  });

  it('Retina 2x：按实际帧宽高 / CSS 视口宽高放大坐标', () => {
    expect(
      computeElementCrop(
        { x: 10, y: 20, width: 100, height: 40 },
        { width: 800, height: 600 },
        { width: 1600, height: 1200 }
      )
    ).toEqual({ x: 20, y: 40, width: 200, height: 80 });
  });

  it('小数缩放（Windows 125%）：按比例换算且向外取整不缺边', () => {
    // 帧宽 1000 / 视口 800 = 1.25
    const crop = computeElementCrop(
      { x: 10.4, y: 20.6, width: 99.2, height: 39.4 },
      { width: 800, height: 600 },
      { width: 1000, height: 750 }
    );
    expect(crop).toEqual({ x: 13, y: 25, width: 124, height: 50 });
    // left=floor(10.4*1.25)=13, top=floor(20.6*1.25)=25
    // right=ceil((10.4+99.2)*1.25)=ceil(137)=137 => width 124
    // bottom=ceil((20.6+39.4)*1.25)=ceil(75)=75 => height 50
  });

  it('完全不可见返回 null（clip_out_of_view）', () => {
    expect(
      computeElementCrop(
        { x: 900, y: 10, width: 100, height: 40 },
        { width: 800, height: 600 },
        { width: 800, height: 600 }
      )
    ).toBeNull();
    expect(
      computeElementCrop(
        { x: 10, y: 10, width: 0, height: 40 },
        { width: 800, height: 600 },
        { width: 800, height: 600 }
      )
    ).toBeNull();
  });

  it('超出视口的部分被裁掉并夹到帧边界', () => {
    expect(
      computeElementCrop(
        { x: -20, y: 560, width: 100, height: 100 },
        { width: 800, height: 600 },
        { width: 1600, height: 1200 }
      )
    ).toEqual({ x: 0, y: 1120, width: 160, height: 80 });
  });
});
