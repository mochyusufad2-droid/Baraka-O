import {
  latLngToWorldPx,
  loadTileImage,
} from './OrienteeringMapPrintModal';

export interface IssomGeoPoint {
  lat: number;
  lng: number;
}

export interface IssomVectorFeature {
  id: number;
  kind:
    | 'OPEN_LAND'
    | 'ROUGH_OPEN'
    | 'PRIVATE_OLIVE'
    | 'FOREST_VEG'
    | 'WATER_AREA'
    | 'WATERWAY'
    | 'PAVED_AREA'
    | 'BUILDING'
    | 'MAJOR_ROAD'
    | 'MINOR_ROAD'
    | 'TRACK_DASHED'
    | 'FOOTPATH_DASHED'
    | 'WALL_FENCE'
    | 'CLIFF_BARRIER';
  isClosed: boolean;
  coords: IssomGeoPoint[];
}

interface OverpassElement {
  type: 'way';
  id: number;
  geometry?: Array<{ lat: number; lon: number }>;
  tags?: Record<string, string>;
}

const overpassCache = new Map<string, IssomVectorFeature[]>();
const terrariumDemTileCache = new Map<string, ImageData | null>();

function bboxKey(south: number, west: number, north: number, east: number): string {
  return `${south.toFixed(4)},${west.toFixed(4)},${north.toFixed(4)},${east.toFixed(4)}`;
}

function classifyOverpassWay(el: OverpassElement): IssomVectorFeature | null {
  if (!el.geometry || el.geometry.length < 2) return null;
  const tags = el.tags || {};
  const coords = el.geometry.map((pt) => ({ lat: pt.lat, lng: pt.lon }));
  const first = coords[0];
  const last = coords[coords.length - 1];
  const isClosed =
    coords.length >= 4 &&
    Math.abs(first.lat - last.lat) < 1e-6 &&
    Math.abs(first.lng - last.lng) < 1e-6;

  // 1. Buildings (ISSOM 521 Dark Grey #737373 + black outline)
  if (tags.building && tags.building !== 'no') {
    return {
      id: el.id,
      kind: 'BUILDING',
      isClosed: true,
      coords,
    };
  }

  // 2. Water bodies & waterways (ISSOM Blue #00A0DF)
  if (
    tags.natural === 'water' ||
    tags.water ||
    tags.landuse === 'reservoir' ||
    tags.landuse === 'basin' ||
    tags.waterway === 'riverbank'
  ) {
    return {
      id: el.id,
      kind: 'WATER_AREA',
      isClosed: true,
      coords,
    };
  }
  if (
    tags.waterway === 'river' ||
    tags.waterway === 'stream' ||
    tags.waterway === 'canal' ||
    tags.waterway === 'drain' ||
    tags.waterway === 'ditch'
  ) {
    return {
      id: el.id,
      kind: 'WATERWAY',
      isClosed: false,
      coords,
    };
  }

  // 3. Barriers / Walls / Fences / Cliffs
  if (tags.natural === 'cliff' || tags.barrier === 'retaining_wall') {
    return {
      id: el.id,
      kind: 'CLIFF_BARRIER',
      isClosed: false,
      coords,
    };
  }
  if (
    tags.barrier === 'wall' ||
    tags.barrier === 'fence' ||
    tags.barrier === 'hedge' ||
    tags.barrier === 'city_wall'
  ) {
    return {
      id: el.id,
      kind: 'WALL_FENCE',
      isClosed: false,
      coords,
    };
  }

  // 4. Highways / Roads / Paths / Tracks
  if (tags.highway) {
    const hw = tags.highway;
    if (tags.area === 'yes' && isClosed) {
      return {
        id: el.id,
        kind: 'PAVED_AREA',
        isClosed: true,
        coords,
      };
    }
    if (
      hw === 'motorway' ||
      hw === 'trunk' ||
      hw === 'primary' ||
      hw === 'secondary' ||
      hw === 'tertiary' ||
      hw === 'motorway_link' ||
      hw === 'primary_link' ||
      hw === 'secondary_link' ||
      hw === 'tertiary_link'
    ) {
      return {
        id: el.id,
        kind: 'MAJOR_ROAD',
        isClosed: false,
        coords,
      };
    }
    if (
      hw === 'residential' ||
      hw === 'unclassified' ||
      hw === 'living_street' ||
      hw === 'service' ||
      hw === 'road'
    ) {
      return {
        id: el.id,
        kind: 'MINOR_ROAD',
        isClosed: false,
        coords,
      };
    }
    if (hw === 'track') {
      return {
        id: el.id,
        kind: 'TRACK_DASHED',
        isClosed: false,
        coords,
      };
    }
    if (
      hw === 'footway' ||
      hw === 'path' ||
      hw === 'steps' ||
      hw === 'cycleway' ||
      hw === 'pedestrian' ||
      hw === 'bridleway'
    ) {
      return {
        id: el.id,
        kind: 'FOOTPATH_DASHED',
        isClosed: false,
        coords,
      };
    }
  }

  // 5. Paved areas / Parking / Courtyards
  if (
    isClosed &&
    (tags.amenity === 'parking' ||
      tags.amenity === 'courtyard' ||
      tags.aeroway === 'apron')
  ) {
    return {
      id: el.id,
      kind: 'PAVED_AREA',
      isClosed: true,
      coords,
    };
  }

  // 6. Olive Green Settlement / Private Ground / School / Commercial / Yard (ISSOM 520 #A5B452)
  if (
    isClosed &&
    (tags.landuse === 'residential' ||
      tags.landuse === 'farmyard' ||
      tags.landuse === 'industrial' ||
      tags.landuse === 'commercial' ||
      tags.landuse === 'retail' ||
      tags.landuse === 'garages' ||
      tags.landuse === 'allotments' ||
      tags.amenity === 'school' ||
      tags.amenity === 'university' ||
      tags.amenity === 'college' ||
      tags.amenity === 'hospital' ||
      tags.amenity === 'place_of_worship' ||
      tags.leisure === 'garden')
  ) {
    return {
      id: el.id,
      kind: 'PRIVATE_OLIVE',
      isClosed: true,
      coords,
    };
  }

  // 7. Rough Open / Cultivated / Farmland with black dot screen (ISSOM 403/415 #F9B256 + dots)
  if (
    isClosed &&
    (tags.landuse === 'farmland' ||
      tags.landuse === 'orchard' ||
      tags.landuse === 'vineyard' ||
      tags.landuse === 'plant_nursery' ||
      tags.natural === 'heath' ||
      tags.natural === 'scrub' ||
      tags.natural === 'grassland')
  ) {
    return {
      id: el.id,
      kind: 'ROUGH_OPEN',
      isClosed: true,
      coords,
    };
  }

  // 8. Open Land / Pitch / Park / Meadow (ISSOM 401 #FDBE6F)
  if (
    isClosed &&
    (tags.landuse === 'grass' ||
      tags.landuse === 'meadow' ||
      tags.landuse === 'recreation_ground' ||
      tags.landuse === 'village_green' ||
      tags.leisure === 'pitch' ||
      tags.leisure === 'park' ||
      tags.leisure === 'playground' ||
      tags.leisure === 'golf_course' ||
      tags. leisure === 'stadium' ||
      tags.natural === 'fell' ||
      tags.natural === 'sand')
  ) {
    return {
      id: el.id,
      kind: 'OPEN_LAND',
      isClosed: true,
      coords,
    };
  }

  // 9. Dense Vegetation / Thicket / Wood stripes (ISSOM Green #78C679)
  if (
    isClosed &&
    (tags.natural === 'wood' ||
      tags.landuse === 'forest' ||
      tags.natural === 'wetland')
  ) {
    return {
      id: el.id,
      kind: 'FOREST_VEG',
      isClosed: true,
      coords,
    };
  }

  return null;
}

export async function fetchIssomOverpassFeatures(
  south: number,
  west: number,
  north: number,
  east: number
): Promise<IssomVectorFeature[]> {
  const key = bboxKey(south, west, north, east);
  if (overpassCache.has(key)) {
    return overpassCache.get(key) || [];
  }

  const query = `[out:json][timeout:10];(way["building"](${south},${west},${north},${east});way["highway"](${south},${west},${north},${east});way["landuse"](${south},${west},${north},${east});way["natural"](${south},${west},${north},${east});way["leisure"](${south},${west},${north},${east});way["waterway"](${south},${west},${north},${east});way["amenity"](${south},${west},${north},${east});way["barrier"](${south},${west},${north},${east}););out geom;`;

  const endpoints = [
    'https://overpass-api.de/api/interpreter',
    'https://lz4.overpass-api.de/api/interpreter',
    'https://overpass.kumi.systems/api/interpreter',
  ];

  for (const endpoint of endpoints) {
    try {
      const controller = new AbortController();
      const timeoutId = window.setTimeout(() => controller.abort(), 7500);
      const res = await fetch(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/x-www-form-urlencoded;charset=UTF-8',
        },
        body: `data=${encodeURIComponent(query)}`,
        signal: controller.signal,
      });
      window.clearTimeout(timeoutId);
      if (!res.ok) continue;

      const json = (await res.json()) as { elements?: OverpassElement[] };
      const elements = json.elements || [];
      const features: IssomVectorFeature[] = [];
      for (const el of elements) {
        if (el.type !== 'way') continue;
        const feat = classifyOverpassWay(el);
        if (feat) features.push(feat);
      }
      overpassCache.set(key, features);
      return features;
    } catch {
      // try next mirror
    }
  }

  return [];
}

async function loadTerrariumTileImageData(
  z: number,
  x: number,
  y: number
): Promise<ImageData | null> {
  const key = `${z}/${x}/${y}`;
  if (terrariumDemTileCache.has(key)) {
    return terrariumDemTileCache.get(key) || null;
  }
  const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${x}/${y}.png`;
  const img = await loadTileImage(url);
  if (!img) {
    terrariumDemTileCache.set(key, null);
    return null;
  }
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 256;
  const ctx = c.getContext('2d');
  if (!ctx) return null;
  ctx.drawImage(img, 0, 0);
  const imgData = ctx.getImageData(0, 0, 256, 256);
  terrariumDemTileCache.set(key, imgData);
  return imgData;
}

export interface ContourSegment {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  elev: number;
  isIndexContour: boolean;
  downhillNx: number;
  downhillNy: number;
}

/**
 * Menghitung garis kontur ketinggian (interval 5m, index tiap 25m) beserta arah lereng turun (slope ticks)
 * menggunakan tile DEM Terrarium AWS (Copernicus/SRTM global DEM).
 */
export async function computeIssomContoursOnMapArea(
  mapX: number,
  mapY: number,
  mapW: number,
  mapH: number,
  centerLat: number,
  centerLng: number,
  tileZoom: number,
  tilePxToCanvasPx: number,
  contourIntervalMeters = 5
): Promise<ContourSegment[]> {
  const demZoom = Math.max(12, Math.min(15, tileZoom));
  const centerDemWorld = latLngToWorldPx(centerLat, centerLng, demZoom);
  const zoomDiffScale = Math.pow(2, tileZoom - demZoom);
  const demPxToCanvasPx = tilePxToCanvasPx * zoomDiffScale;

  const halfDemW = mapW / (2 * demPxToCanvasPx);
  const halfDemH = mapH / (2 * demPxToCanvasPx);

  const minDemX = centerDemWorld.x - halfDemW;
  const maxDemX = centerDemWorld.x + halfDemW;
  const minDemY = centerDemWorld.y - halfDemH;
  const maxDemY = centerDemWorld.y + halfDemH;

  const minTx = Math.floor(minDemX / 256);
  const maxTx = Math.floor(maxDemX / 256);
  const minTy = Math.floor(minDemY / 256);
  const maxTy = Math.floor(maxDemY / 256);

  const tasks: Array<Promise<{ tx: number; ty: number; data: ImageData | null }>> = [];
  for (let tx = minTx; tx <= maxTx; tx++) {
    for (let ty = minTy; ty <= maxTy; ty++) {
      tasks.push(
        loadTerrariumTileImageData(demZoom, tx, ty).then((data) => ({
          tx,
          ty,
          data,
        }))
      );
    }
  }
  const tileMap = new Map<string, ImageData>();
  const loaded = await Promise.all(tasks);
  for (const item of loaded) {
    if (item.data) {
      tileMap.set(`${item.tx}/${item.ty}`, item.data);
    }
  }
  if (tileMap.size === 0) return [];

  const sampleRawDemWorld = (wx: number, wy: number): number | null => {
    const tx = Math.floor(wx / 256);
    const ty = Math.floor(wy / 256);
    const tile = tileMap.get(`${tx}/${ty}`);
    if (!tile) return null;
    const px = Math.max(0, Math.min(255, Math.floor(wx - tx * 256)));
    const py = Math.max(0, Math.min(255, Math.floor(wy - ty * 256)));
    const idx = (py * 256 + px) * 4;
    const r = tile.data[idx];
    const g = tile.data[idx + 1];
    const b = tile.data[idx + 2];
    const elev = r * 256 + g + b / 256 - 32768;
    if (elev < -500 || elev > 9000) return null;
    return elev;
  };

  // Buat grid ketinggian beresolusi 110 x 110 di atas kanvas peta lalu haluskan (Gaussian-like smoothing)
  // agar lekukan kontur mulus persis seperti kurva Bezier pada peta OOMap / ISSOM.
  const cols = 105;
  const rows = Math.max(60, Math.round((cols * mapH) / Math.max(1, mapW)));
  const rawGrid: number[][] = [];

  for (let r = 0; r <= rows; r++) {
    const rowArr: number[] = [];
    const wy = minDemY + (r / rows) * (maxDemY - minDemY);
    for (let c = 0; c <= cols; c++) {
      const wx = minDemX + (c / cols) * (maxDemX - minDemX);
      const val = sampleRawDemWorld(wx, wy);
      rowArr.push(val ?? 0);
    }
    rawGrid.push(rowArr);
  }

  // 3 passes box-smoothing 3x3 untuk menghasilkan kurva kontur orienteering yang organik dan halus
  let grid = rawGrid;
  for (let pass = 0; pass < 3; pass++) {
    const nextGrid: number[][] = [];
    for (let r = 0; r <= rows; r++) {
      const rowArr: number[] = [];
      for (let c = 0; c <= cols; c++) {
        let sum = 0;
        let weightSum = 0;
        for (let dr = -1; dr <= 1; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            const nr = Math.max(0, Math.min(rows, r + dr));
            const nc = Math.max(0, Math.min(cols, c + dc));
            const w = dr === 0 && dc === 0 ? 4 : dr === 0 || dc === 0 ? 2 : 1;
            sum += grid[nr][nc] * w;
            weightSum += w;
          }
        }
        rowArr.push(sum / weightSum);
      }
      nextGrid.push(rowArr);
    }
    grid = nextGrid;
  }

  let minElev = Infinity;
  let maxElev = -Infinity;
  for (let r = 0; r <= rows; r++) {
    for (let c = 0; c <= cols; c++) {
      const v = grid[r][c];
      if (v < minElev) minElev = v;
      if (v > maxElev) maxElev = v;
    }
  }
  if (!Number.isFinite(minElev) || !Number.isFinite(maxElev) || maxElev - minElev < 1.5) {
    return [];
  }

  const startLevel =
    Math.ceil(minElev / contourIntervalMeters) * contourIntervalMeters;
  const endLevel =
    Math.floor(maxElev / contourIntervalMeters) * contourIntervalMeters;

  const cellW = mapW / cols;
  const cellH = mapH / rows;
  const segments: ContourSegment[] = [];

  const interp = (v1: number, v2: number, level: number): number => {
    const denom = v2 - v1;
    if (Math.abs(denom) < 1e-6) return 0.5;
    return Math.max(0, Math.min(1, (level - v1) / denom));
  };

  for (let level = startLevel; level <= endLevel; level += contourIntervalMeters) {
    const isIndexContour = Math.round(level) % (contourIntervalMeters * 5) === 0;

    for (let r = 0; r < rows; r++) {
      const yTop = mapY + r * cellH;
      const yBot = yTop + cellH;
      for (let c = 0; c < cols; c++) {
        const xLeft = mapX + c * cellW;
        const xRight = xLeft + cellW;

        const vTL = grid[r][c];
        const vTR = grid[r][c + 1];
        const vBR = grid[r + 1][c + 1];
        const vBL = grid[r + 1][c];

        let mask = 0;
        if (vTL >= level) mask |= 8;
        if (vTR >= level) mask |= 4;
        if (vBR >= level) mask |= 2;
        if (vBL >= level) mask |= 1;
        if (mask === 0 || mask === 15) continue;

        const topPt = {
          x: xLeft + interp(vTL, vTR, level) * cellW,
          y: yTop,
        };
        const rightPt = {
          x: xRight,
          y: yTop + interp(vTR, vBR, level) * cellH,
        };
        const botPt = {
          x: xLeft + interp(vBL, vBR, level) * cellW,
          y: yBot,
        };
        const leftPt = {
          x: xLeft,
          y: yTop + interp(vTL, vBL, level) * cellH,
        };

        // Hitung vektor gradien turun (downhill normal) untuk menggambar slope tick
        const dzdx = (vTR + vBR - (vTL + vBL)) * 0.5;
        const dzdy = (vBL + vBR - (vTL + vTR)) * 0.5;
        const gradLen = Math.hypot(dzdx, dzdy) || 1;
        const downhillNx = -dzdx / gradLen;
        const downhillNy = -dzdy / gradLen;

        const addSeg = (a: { x: number; y: number }, b: { x: number; y: number }) => {
          segments.push({
            x1: a.x,
            y1: a.y,
            x2: b.x,
            y2: b.y,
            elev: level,
            isIndexContour,
            downhillNx,
            downhillNy,
          });
        };

        switch (mask) {
          case 1:
          case 14:
            addSeg(leftPt, botPt);
            break;
          case 2:
          case 13:
            addSeg(botPt, rightPt);
            break;
          case 3:
          case 12:
            addSeg(leftPt, rightPt);
            break;
          case 4:
          case 11:
            addSeg(topPt, rightPt);
            break;
          case 5:
            addSeg(leftPt, topPt);
            addSeg(botPt, rightPt);
            break;
          case 6:
          case 9:
            addSeg(topPt, botPt);
            break;
          case 7:
          case 8:
            addSeg(leftPt, topPt);
            break;
          case 10:
            addSeg(leftPt, botPt);
            addSeg(topPt, rightPt);
            break;
        }
      }
    }
  }

  return segments;
}

function createDotScreenPattern(
  spacingPx: number,
  dotRadiusPx: number,
  bgColor: string,
  dotColor = '#111827'
): CanvasPattern | null {
  const step = Math.max(4, Math.round(spacingPx));
  const pCanvas = document.createElement('canvas');
  pCanvas.width = step;
  pCanvas.height = step;
  const pCtx = pCanvas.getContext('2d');
  if (!pCtx) return null;

  pCtx.fillStyle = bgColor;
  pCtx.fillRect(0, 0, step, step);

  pCtx.fillStyle = dotColor;
  pCtx.beginPath();
  pCtx.arc(step / 2, step / 2, Math.max(0.9, dotRadiusPx), 0, Math.PI * 2);
  pCtx.fill();

  return pCtx.createPattern(pCanvas, 'repeat');
}

function createGreenStripePattern(spacingPx: number): CanvasPattern | null {
  const step = Math.max(5, Math.round(spacingPx));
  const pCanvas = document.createElement('canvas');
  pCanvas.width = step;
  pCanvas.height = step;
  const pCtx = pCanvas.getContext('2d');
  if (!pCtx) return null;

  pCtx.strokeStyle = '#73be63';
  pCtx.lineWidth = Math.max(1.5, step * 0.36);
  pCtx.beginPath();
  pCtx.moveTo(step * 0.5, 0);
  pCtx.lineTo(step * 0.5, step);
  pCtx.stroke();

  return pCtx.createPattern(pCanvas, 'repeat');
}

/**
 * Menggambar kanvas peta bergaya ISSOM / PseudO (seperti OpenOrienteeringMap OOMap v4)
 * atau Street-O di atas area kanvas peta.
 */
export async function renderIssomVectorMapOnContext(
  ctx: CanvasRenderingContext2D,
  mode: 'ISSOM_PSEUDO' | 'ISSOM_STREETO',
  mapX: number,
  mapY: number,
  mapW: number,
  mapH: number,
  pxPerMm: number,
  centerLat: number,
  centerLng: number,
  minLat: number,
  maxLat: number,
  minLng: number,
  maxLng: number,
  tileZoom: number,
  tilePxToCanvasPx: number,
  worldToCanvas: (lat: number, lng: number) => { x: number; y: number }
): Promise<boolean> {
  // Perluas bounding box Overpass sesuai area kanvas yang tercetak
  const latPad = Math.max(0.0055, (maxLat - minLat) * 0.85);
  const lngPad = Math.max(0.0055, (maxLng - minLng) * 0.85);
  const south = minLat - latPad;
  const north = maxLat + latPad;
  const west = minLng - lngPad;
  const east = maxLng + lngPad;

  const [features, contours] = await Promise.all([
    fetchIssomOverpassFeatures(south, west, north, east),
    computeIssomContoursOnMapArea(
      mapX,
      mapY,
      mapW,
      mapH,
      centerLat,
      centerLng,
      tileZoom,
      tilePxToCanvasPx,
      5
    ),
  ]);

  // 1. Background putih murni ISSOM (runnable forest / background)
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(mapX, mapY, mapW, mapH);

  const tracePolygon = (coords: IssomGeoPoint[]) => {
    ctx.beginPath();
    coords.forEach((pt, idx) => {
      const c = worldToCanvas(pt.lat, pt.lng);
      if (idx === 0) ctx.moveTo(c.x, c.y);
      else ctx.lineTo(c.x, c.y);
    });
  };

  if (mode === 'ISSOM_PSEUDO') {
    const roughDotPattern = createDotScreenPattern(
      2.1 * pxPerMm,
      0.34 * pxPerMm,
      '#fba949',
      '#1e293b'
    );
    const forestStripePattern = createGreenStripePattern(1.45 * pxPerMm);

    // 2. Layer Poligon Area: Open Land (#fdd08e), Rough Open dengan dot screen (#fba949 + titik),
    //    Forest Vegetation stripes, dan Olive Green Private Settlement (#a5b452)
    for (const f of features) {
      if (f.kind === 'OPEN_LAND') {
        tracePolygon(f.coords);
        ctx.closePath();
        ctx.fillStyle = '#fdd08e';
        ctx.fill();
      } else if (f.kind === 'ROUGH_OPEN') {
        tracePolygon(f.coords);
        ctx.closePath();
        ctx.fillStyle = roughDotPattern || '#fba949';
        ctx.fill();
      } else if (f.kind === 'FOREST_VEG') {
        tracePolygon(f.coords);
        ctx.closePath();
        ctx.fillStyle = forestStripePattern || 'rgba(115, 190, 99, 0.35)';
        ctx.fill();
      }
    }

    for (const f of features) {
      if (f.kind === 'PRIVATE_OLIVE') {
        tracePolygon(f.coords);
        ctx.closePath();
        ctx.fillStyle = '#a5b452';
        ctx.fill();
      } else if (f.kind === 'PAVED_AREA') {
        tracePolygon(f.coords);
        ctx.closePath();
        ctx.fillStyle = '#e5b887';
        ctx.fill();
        ctx.strokeStyle = '#111827';
        ctx.lineWidth = Math.max(0.8, 0.14 * pxPerMm);
        ctx.stroke();
      }
    }
  }

  // 3. Layer Garis Kontur 5m ISSOM Cokelat (#c8641e) + Slope Ticks (garis arah turun lereng)
  if (contours.length > 0) {
    ctx.save();
    ctx.strokeStyle = '#c8641e';
    ctx.lineCap = 'round';
    const normalContourW = Math.max(1.0, 0.19 * pxPerMm);
    const indexContourW = Math.max(1.6, 0.32 * pxPerMm);
    const tickLengthPx = Math.max(2.5, 0.68 * pxPerMm);

    contours.forEach((seg, idx) => {
      ctx.lineWidth = seg.isIndexContour ? indexContourW : normalContourW;
      ctx.beginPath();
      ctx.moveTo(seg.x1, seg.y1);
      ctx.lineTo(seg.x2, seg.y2);
      ctx.stroke();

      // Gambar slope tick (garis pendek tegak lurus kontur ke arah lereng turun) secara berkala seperti di PDF OOMap
      if (idx % 29 === 0) {
        const mx = (seg.x1 + seg.x2) * 0.5;
        const my = (seg.y1 + seg.y2) * 0.5;
        ctx.lineWidth = normalContourW;
        ctx.beginPath();
        ctx.moveTo(mx, my);
        ctx.lineTo(
          mx + seg.downhillNx * tickLengthPx,
          my + seg.downhillNy * tickLengthPx
        );
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  // 4. Layer Perairan: Danau/Kolam & Sungai/Saluran Air (ISSOM Cyan #00a0df)
  ctx.save();
  for (const f of features) {
    if (f.kind === 'WATER_AREA') {
      tracePolygon(f.coords);
      ctx.closePath();
      ctx.fillStyle = '#00a0df';
      ctx.fill();
      ctx.strokeStyle = '#005f87';
      ctx.lineWidth = Math.max(1, 0.18 * pxPerMm);
      ctx.stroke();
    } else if (f.kind === 'WATERWAY') {
      tracePolygon(f.coords);
      ctx.strokeStyle = '#00a0df';
      ctx.lineWidth = Math.max(1.4, 0.32 * pxPerMm);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 5. Layer Jalan Setapak & Track Putus-putus Hitam (ISSOM Footpath / Track)
  ctx.save();
  ctx.strokeStyle = '#090d16';
  ctx.lineCap = 'butt';
  for (const f of features) {
    if (f.kind === 'TRACK_DASHED') {
      ctx.setLineDash([Math.round(2.1 * pxPerMm), Math.round(0.75 * pxPerMm)]);
      ctx.lineWidth = Math.max(1.4, 0.34 * pxPerMm);
      tracePolygon(f.coords);
      ctx.stroke();
    } else if (f.kind === 'FOOTPATH_DASHED') {
      ctx.setLineDash([Math.round(1.35 * pxPerMm), Math.round(0.6 * pxPerMm)]);
      ctx.lineWidth = Math.max(1.1, 0.25 * pxPerMm);
      tracePolygon(f.coords);
      ctx.stroke();
    }
  }
  ctx.setLineDash([]);
  ctx.restore();

  // 6. Layer Jalan Aspal (ISSOM Paved Road: Casing Hitam di bawah + Isian Cokelat/Oranye Muda #dea368 di atas)
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const minorOuterW = Math.max(2.6, 0.72 * pxPerMm);
  const minorInnerW = Math.max(1.5, 0.46 * pxPerMm);
  const majorOuterW = Math.max(3.6, 1.05 * pxPerMm);
  const majorInnerW = Math.max(2.2, 0.72 * pxPerMm);

  // Casing hitam semua jalan terlebih dahulu agar persimpangan jalan menyatu mulus
  ctx.strokeStyle = '#090d16';
  for (const f of features) {
    if (f.kind === 'MINOR_ROAD') {
      ctx.lineWidth = minorOuterW;
      tracePolygon(f.coords);
      ctx.stroke();
    } else if (f.kind === 'MAJOR_ROAD') {
      ctx.lineWidth = majorOuterW;
      tracePolygon(f.coords);
      ctx.stroke();
    }
  }

  // Isi bagian tengah jalan (Cokelat Muda #dea368 untuk PseudO, Putih untuk Street-O)
  ctx.strokeStyle = mode === 'ISSOM_PSEUDO' ? '#dea368' : '#ffffff';
  for (const f of features) {
    if (f.kind === 'MINOR_ROAD') {
      ctx.lineWidth = minorInnerW;
      tracePolygon(f.coords);
      ctx.stroke();
    } else if (f.kind === 'MAJOR_ROAD') {
      ctx.lineWidth = majorInnerW;
      tracePolygon(f.coords);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 7. Layer Pagar / Tembok / Tebing (ISSOM Black lines with tags)
  ctx.save();
  ctx.strokeStyle = '#090d16';
  for (const f of features) {
    if (f.kind === 'WALL_FENCE') {
      ctx.lineWidth = Math.max(1.0, 0.2 * pxPerMm);
      tracePolygon(f.coords);
      ctx.stroke();
    } else if (f.kind === 'CLIFF_BARRIER') {
      ctx.lineWidth = Math.max(1.6, 0.35 * pxPerMm);
      tracePolygon(f.coords);
      ctx.stroke();
    }
  }
  ctx.restore();

  // 8. Layer Bangunan ISSOM 521 (Abu-abu gelap #737373 dengan garis tepi hitam tegas #090d16, tanpa teks nama)
  ctx.save();
  ctx.fillStyle = '#737373';
  ctx.strokeStyle = '#090d16';
  ctx.lineWidth = Math.max(1.0, 0.2 * pxPerMm);
  for (const f of features) {
    if (f.kind === 'BUILDING') {
      tracePolygon(f.coords);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    }
  }
  ctx.restore();

  return features.length > 0 || contours.length > 0;
}
