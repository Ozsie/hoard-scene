// Iso wall-face light shading — the surface-compositing half of
// height-aware surface lighting. The consumer resolves each face's
// illumination through its own lighting engine (e.g.
// @hoard-engine/lighting's `surfaceIllumination` against explicit
// emitter/receiver geometry — emitter heights, face normals and sample
// points are consumer knowledge, this package has no wall/floor
// vocabulary); this module only projects the resolved per-face scalars
// onto the wall-prism faces and composites them additively. The painters
// join the ordinary depth queue at the wall cell's depth, so depth
// ordering and painter integration behave exactly like any other
// painter, and the face clip keeps the light inside the face quad.

import { gradientStopColor } from './colors';
import type { ScenePoint } from './contracts';
import type { SceneIsoPainterView, SceneIsoWorldView } from './isoCanvas';
import { worldToScreen, type SceneIsoView } from './isoView';

// The two exposed faces of a wall prism, named as `drawWallCell` paints
// them: 'south' is the left screen face (west→south ground edge), 'east'
// the right one (south→east ground edge).
export type SceneIsoWallFace = 'south' | 'east';

// One resolved illumination contribution on a wall face: the light's
// colour, its peak brightness (descriptor intensity × animation scale)
// and the surface-illumination scalars in [0, 1] at the face's bottom and
// top edge midpoints, resolved by the consumer from its emitter/receiver
// geometry (3D distance falloff × diffuse facing).
export type SceneIsoWallLightContribution = {
  color: string;
  intensity: number;
  bottom: number;
  top: number;
};

// One exposed wall face to shade, in grid cells. `heightPx` overrides
// the face's screen-pixel extrusion (without it the world's
// `wallHeightPx × projection.by` is used, like `drawWallCell`).
export type SceneIsoWallFaceLight = {
  x: number;
  y: number;
  face: SceneIsoWallFace;
  heightPx?: number;
  contributions: SceneIsoWallLightContribution[];
};

// The seam expansion along the ground edge, in canvas pixels, so
// adjacent coplanar faces do not show a gap between their light fills.
const WALL_FACE_LIGHT_SEAM_PX = 1;

const clamp01 = (value: number): number =>
  Number.isNaN(value) ? 0 : Math.min(1, Math.max(0, value));

// Builds one painter per shaded wall face. Each painter draws its face
// quad clipped, with one additive vertical gradient per contribution
// (bottom scalar at the ground edge, top scalar at the lifted edge), so
// overlapping lights add up like the rest of the light pass. Faces fully
// outside the view are culled; faces without contributions draw nothing.
export const buildIsoWallFaceLightPainters = (
  world: SceneIsoWorldView,
  view: SceneIsoView,
  faces: SceneIsoWallFaceLight[],
): SceneIsoPainterView[] => {
  const { cellSize } = world;
  const painters: SceneIsoPainterView[] = [];
  for (const faceLight of faces) {
    const { x, y, face } = faceLight;
    if (faceLight.contributions.length === 0) continue;
    const wallHeight =
      faceLight.heightPx ?? world.wallHeightPx * view.projection.by;
    if (wallHeight <= 0) continue;

    const west = worldToScreen(view, x * cellSize, (y + 1) * cellSize);
    const south = worldToScreen(view, (x + 1) * cellSize, (y + 1) * cellSize);
    const east = worldToScreen(view, (x + 1) * cellSize, y * cellSize);
    const groundA = face === 'south' ? west : south;
    const groundB = face === 'south' ? south : east;
    const lift = (point: ScenePoint): ScenePoint => ({
      x: point.x,
      y: point.y - wallHeight,
    });

    // Expand the ground edge slightly along its own direction so shared
    // edges between adjacent faces leave no seam.
    const edge = { x: groundB.x - groundA.x, y: groundB.y - groundA.y };
    const edgeLength = Math.hypot(edge.x, edge.y);
    const seam = edgeLength > 0 ? WALL_FACE_LIGHT_SEAM_PX / edgeLength : 0;
    const p0 = { x: groundA.x - edge.x * seam, y: groundA.y - edge.y * seam };
    const p1 = { x: groundB.x + edge.x * seam, y: groundB.y + edge.y * seam };
    const quad = [p0, p1, lift(p1), lift(p0)];

    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const point of quad) {
      minX = Math.min(minX, point.x);
      minY = Math.min(minY, point.y);
      maxX = Math.max(maxX, point.x);
      maxY = Math.max(maxY, point.y);
    }
    if (maxX < 0 || minX > view.width || maxY < 0 || minY > view.height) {
      continue;
    }

    const contributions = faceLight.contributions;
    painters.push({
      // The wall cell center, so the painter sorts with the wall itself.
      position: { x: (x + 0.5) * cellSize, y: (y + 0.5) * cellSize },
      draw: (ctx) => {
        ctx.save();
        ctx.beginPath();
        ctx.moveTo(quad[0].x, quad[0].y);
        for (let i = 1; i < quad.length; i += 1) {
          ctx.lineTo(quad[i].x, quad[i].y);
        }
        ctx.closePath();
        ctx.clip();
        ctx.globalCompositeOperation = 'lighter';
        // The gradient axis runs along the face's vertical (lift)
        // direction: from the top edge midpoint down to the ground edge
        // midpoint, so stop 0 carries the top scalar and stop 1 the
        // bottom scalar.
        const topMid = {
          x: (quad[2].x + quad[3].x) / 2,
          y: (quad[2].y + quad[3].y) / 2,
        };
        const bottomMid = { x: (p0.x + p1.x) / 2, y: (p0.y + p1.y) / 2 };
        for (const contribution of contributions) {
          const peak = clamp01(contribution.intensity);
          const top = clamp01(contribution.top) * peak;
          const bottom = clamp01(contribution.bottom) * peak;
          if (top <= 0 && bottom <= 0) continue;
          const gradient = ctx.createLinearGradient(
            topMid.x,
            topMid.y,
            bottomMid.x,
            bottomMid.y,
          );
          gradient.addColorStop(0, gradientStopColor(contribution.color, top));
          gradient.addColorStop(
            1,
            gradientStopColor(contribution.color, bottom),
          );
          ctx.fillStyle = gradient;
          ctx.fillRect(minX, minY, maxX - minX, maxY - minY);
        }
        ctx.restore();
      },
    });
  }
  return painters;
};
