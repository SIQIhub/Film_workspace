import { describe, expect, it } from 'vitest';
import { planImageTiles, resolveCropPixels } from './image-operation-plan';
import { selectAspect } from './image-crop-selection';
import { buildRegionEditPrompt, syncRegionPrompt } from './image-region-edit';

describe('SIQI 图片工具使用原图坐标', () => {
  it('用原图尺寸导出用户在裁剪窗口选择的方形区域', () => {
    const size = { width: 320, height: 180 };
    const selection = selectAspect({ x: .1, y: .1, width: .8, height: .8 }, size.height / size.width);
    expect(resolveCropPixels(size, selection)).toEqual({ x: 70, y: 0, width: 180, height: 180 });
  });

  it('自定义宫格按从左到右、从上到下的顺序覆盖奇数边长的全部像素', () => {
    const tiles = planImageTiles({ width: 7, height: 5 }, { rows: 2, columns: 3 });
    expect(tiles.map(t => [t.x, t.y, t.width, t.height])).toEqual([
      [0, 0, 2, 2], [2, 0, 2, 2], [4, 0, 3, 2],
      [0, 2, 2, 3], [2, 2, 2, 3], [4, 2, 3, 3],
    ]);
  });

  it('删除区域后保留其他编号，并按模型实际可以接受的参考输入生成提示词', () => {
    const first = { index: 1, x: 8, y: 20, width: 20, height: 8 };
    const second = { index: 2, x: 100, y: 40, width: 80, height: 10 };
    const prompt = syncRegionPrompt('@区域1 清理左侧\n@区域2 变红', [first, second], [second]);
    expect(prompt).toBe('@区域2 变红');
    const request = buildRegionEditPrompt({ prompt, regions: [second], size: { width: 200, height: 100 }, annotatedReference: false, mask: false });
    expect(request).toContain('区域2：左 50%，上 40%，宽 40%，高 10%');
    expect(request).toContain('【区域2】 变红');
    expect(request).not.toContain('第二张参考图');
  });
});
