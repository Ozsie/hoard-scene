import { describe, expect, it } from 'vitest';
import {
  buildIsoWallFaceLightPainters,
  type SceneIsoWallFaceLight,
} from './isoWallLights';
import type { SceneIsoWorldView } from './isoCanvas';
import { createIsoProjection } from './isoProjection';
import { createIsoView, worldToScreen } from './isoView';

const CELL = 32;

type Recorded = {
  paths: { x: number; y: number }[][];
  clips: number;
  composites: string[];
  gradients: { from: number[]; stops: [number, string][] }[];
  fillRects: number[];
  fillStyles: unknown[];
};

const recordingCtx = (): { ctx: CanvasRenderingContext2D; rec: Recorded } => {
  const rec: Recorded = {
    paths: [],
    clips: 0,
    composites: [],
    gradients: [],
    fillRects: [],
    fillStyles: [],
  };
  let currentPath: { x: number; y: number }[] = [];
  const ctx = {
    globalCompositeOperation: 'source-over',
    save: () => undefined,
    restore: () => undefined,
    beginPath: () => {
      currentPath = [];
    },
    moveTo: (x: number, y: number) => {
      currentPath.push({ x, y });
    },
    lineTo: (x: number, y: number) => {
      currentPath.push({ x, y });
    },
    closePath: () => {
      rec.paths.push(currentPath);
    },
    clip: () => {
      rec.clips += 1;
    },
    createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
      const gradient = {
        from: [x0, y0, x1, y1],
        stops: [] as [number, string][],
        addColorStop(offset: number, color: string) {
          gradient.stops.push([offset, color]);
        },
      };
      rec.gradients.push(gradient);
      return gradient;
    },
    fillRect: (x: number, y: number, w: number, h: number) => {
      rec.fillRects.push(x, y, w, h);
    },
    set fillStyle(value: unknown) {
      rec.fillStyles.push(value);
    },
    get fillStyle() {
      return '';
    },
  };
  return {
    ctx: ctx as unknown as CanvasRenderingContext2D,
    rec,
  };
};

const world = (
  overrides: Partial<SceneIsoWorldView> = {},
): SceneIsoWorldView => ({
  rows: ['WW', 'WF'],
  cellSize: CELL,
  wallCell: 'W',
  doorCell: 'D',
  wallHeightPx: 24,
  palette: {
    background: '#000',
    floor: '#111',
    door: '#222',
    wallTop: '#333',
    wallSouth: '#444',
    wallEast: '#555',
  },
  ...overrides,
});

const view = createIsoView(
  { x: 16, y: 16 },
  100,
  100,
  CELL,
  createIsoProjection(CELL),
);

describe('buildIsoWallFaceLightPainters', () => {
  it('builds one painter per face, positioned at the wall cell center for the depth queue', () => {
    const faces: SceneIsoWallFaceLight[] = [
      {
        x: 0,
        y: 0,
        face: 'south',
        contributions: [
          { color: '#ff0000', intensity: 0.5, bottom: 0.8, top: 0.4 },
        ],
      },
      {
        x: 1,
        y: 0,
        face: 'east',
        contributions: [
          { color: '#00ff00', intensity: 1, bottom: 0.5, top: 0.5 },
        ],
      },
    ];
    const painters = buildIsoWallFaceLightPainters(world(), view, faces);
    expect(painters).toHaveLength(2);
    expect(painters[0].position).toEqual({
      x: 0.5 * CELL,
      y: 0.5 * CELL,
    });
    expect(painters[1].position).toEqual({
      x: 1.5 * CELL,
      y: 0.5 * CELL,
    });
  });

  it('skips faces without contributions, zero-height faces and off-screen faces', () => {
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      { x: 0, y: 0, face: 'south', contributions: [] },
      {
        x: 0,
        y: 0,
        face: 'east',
        heightPx: 0,
        contributions: [{ color: '#fff', intensity: 1, bottom: 1, top: 1 }],
      },
      {
        x: 500,
        y: 500,
        face: 'south',
        contributions: [{ color: '#fff', intensity: 1, bottom: 1, top: 1 }],
      },
    ]);
    expect(painters).toHaveLength(0);
    const noWallHeight = buildIsoWallFaceLightPainters(
      world({ wallHeightPx: 0 }),
      view,
      [
        {
          x: 0,
          y: 0,
          face: 'south',
          contributions: [{ color: '#fff', intensity: 1, bottom: 1, top: 1 }],
        },
      ],
    );
    expect(noWallHeight).toHaveLength(0);
  });

  it('shades the south face quad with an additive vertical gradient per contribution', () => {
    const { ctx, rec } = recordingCtx();
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      {
        x: 0,
        y: 0,
        face: 'south',
        contributions: [
          { color: '#ff0000', intensity: 0.5, bottom: 0.8, top: 0.4 },
          { color: '#00ff00', intensity: 1, bottom: 0.2, top: 0 },
        ],
      },
    ]);
    painters[0].draw(ctx, { x: 0, y: 0 });

    expect(rec.clips).toBe(1);
    expect(rec.composites).toEqual([]);
    expect(
      (ctx as unknown as { globalCompositeOperation: string })
        .globalCompositeOperation,
    ).toBe('lighter');
    // The face quad: south ground edge west→south of cell (0,0), lifted
    // by wallHeightPx * by = 24 * 0.5 = 12 screen px, expanded by the
    // 1px seam along the edge.
    const west = worldToScreen(view, 0, CELL);
    const south = worldToScreen(view, CELL, CELL);
    // The 1px seam expands along the ground edge's own direction.
    const edgeLength = Math.hypot(south.x - west.x, south.y - west.y);
    const seamX = (south.x - west.x) / edgeLength;
    const seamY = (south.y - west.y) / edgeLength;
    const path = rec.paths[0];
    expect(path).toHaveLength(4); // moveTo + 3 lineTo, then closePath
    expect(path[0].x).toBeCloseTo(west.x - seamX, 5);
    expect(path[0].y).toBeCloseTo(west.y - seamY, 5);
    expect(path[1].x).toBeCloseTo(south.x + seamX, 5);
    expect(path[1].y).toBeCloseTo(south.y + seamY, 5);
    expect(path[2].x).toBeCloseTo(south.x + seamX, 5);
    expect(path[2].y).toBeCloseTo(south.y + seamY - 12, 5);
    expect(path[3].x).toBeCloseTo(west.x - seamX, 5);
    expect(path[3].y).toBeCloseTo(west.y - seamY - 12, 5);
    // One gradient per contribution, axis from the top edge midpoint to
    // the ground edge midpoint; stops carry scalar × intensity.
    expect(rec.gradients).toHaveLength(2);
    expect(rec.gradients[0].stops).toEqual([
      [0, 'rgba(255, 0, 0, 0.2)'],
      [1, 'rgba(255, 0, 0, 0.4)'],
    ]);
    expect(rec.gradients[1].stops).toEqual([
      [0, 'rgba(0, 255, 0, 0)'],
      [1, 'rgba(0, 255, 0, 0.2)'],
    ]);
    // One fillRect per contribution (each records x, y, w, h).
    expect(rec.fillRects).toHaveLength(8);
  });

  it('uses the east ground edge (south→east) for the east face', () => {
    const { ctx, rec } = recordingCtx();
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      {
        x: 0,
        y: 0,
        face: 'east',
        contributions: [{ color: '#ff0000', intensity: 1, bottom: 1, top: 1 }],
      },
    ]);
    painters[0].draw(ctx, { x: 0, y: 0 });
    const south = worldToScreen(view, CELL, CELL);
    const east = worldToScreen(view, CELL, 0);
    const edgeLength = Math.hypot(east.x - south.x, east.y - south.y);
    const seamX = (east.x - south.x) / edgeLength;
    const seamY = (east.y - south.y) / edgeLength;
    const path = rec.paths[0];
    expect(path[0].x).toBeCloseTo(south.x - seamX, 5);
    expect(path[0].y).toBeCloseTo(south.y - seamY, 5);
    expect(path[1].x).toBeCloseTo(east.x + seamX, 5);
    expect(path[1].y).toBeCloseTo(east.y + seamY, 5);
  });

  it('honours a per-face heightPx override for the lift', () => {
    const { ctx, rec } = recordingCtx();
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      {
        x: 0,
        y: 0,
        face: 'south',
        heightPx: 40,
        contributions: [{ color: '#ff0000', intensity: 1, bottom: 1, top: 1 }],
      },
    ]);
    painters[0].draw(ctx, { x: 0, y: 0 });
    const west = worldToScreen(view, 0, CELL);
    const south = worldToScreen(view, CELL, CELL);
    const edgeLength = Math.hypot(south.x - west.x, south.y - west.y);
    const seamY = (south.y - west.y) / edgeLength;
    expect(rec.paths[0][2].y).toBeCloseTo(south.y + seamY - 40, 5);
  });

  it('skips contributions whose scalars are all zero', () => {
    const { ctx, rec } = recordingCtx();
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      {
        x: 0,
        y: 0,
        face: 'south',
        contributions: [
          { color: '#ff0000', intensity: 1, bottom: 0, top: 0 },
          { color: '#00ff00', intensity: 0.5, bottom: 0.4, top: 0.2 },
        ],
      },
    ]);
    painters[0].draw(ctx, { x: 0, y: 0 });
    expect(rec.gradients).toHaveLength(1);
    expect(rec.gradients[0].stops[1]).toEqual([1, 'rgba(0, 255, 0, 0.2)']);
  });

  it('clamps out-of-range scalars and intensity into [0, 1]', () => {
    const { ctx, rec } = recordingCtx();
    const painters = buildIsoWallFaceLightPainters(world(), view, [
      {
        x: 0,
        y: 0,
        face: 'south',
        contributions: [{ color: '#ff0000', intensity: 3, bottom: 2, top: -1 }],
      },
    ]);
    painters[0].draw(ctx, { x: 0, y: 0 });
    expect(rec.gradients[0].stops).toEqual([
      [0, 'rgba(255, 0, 0, 0)'],
      [1, 'rgba(255, 0, 0, 1)'],
    ]);
  });
});
