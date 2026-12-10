import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import QRCode from 'qrcode';
import {
  Compass,
  Download,
  FileText,
  Layers,
  Map as MapIcon,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import { Checkpoint, Course, CourseRaceMode } from '../../types';
import { renderIssomVectorMapOnContext } from './issomVectorRenderer';

export type MapPaperSize = 'A5' | 'A5_2UP_A4' | 'A4' | 'A3';
export type MapPaperOrientation = 'PORTRAIT' | 'LANDSCAPE';
export type MapPrintTileStyle =
  | 'ISSOM_PSEUDO'
  | 'ISSOM_STREETO'
  | 'STREET'
  | 'TOPO'
  | 'SATELLITE';
export type MapScalePreset =
  | 'AUTO'
  | '2500'
  | '4000'
  | '5000'
  | '7500'
  | '10000'
  | '15000'
  | 'CUSTOM';

interface OrienteeringMapPrintModalProps {
  course: Course;
  onClose: () => void;
}

const PAPER_DIMENSIONS_MM: Record<
  'A5' | 'A4' | 'A3',
  { widthMm: number; heightMm: number; label: string }
> = {
  A5: { widthMm: 148, heightMm: 210, label: 'A5 (148 × 210 mm)' },
  A4: { widthMm: 210, heightMm: 297, label: 'A4 (210 × 297 mm)' },
  A3: { widthMm: 297, heightMm: 420, label: 'A3 (297 × 420 mm)' },
};

const TILE_SOURCES: Record<
  MapPrintTileStyle,
  {
    label: string;
    maxZoom: number;
    attribution: string;
    buildUrl: (z: number, x: number, y: number) => string;
    fallbackUrl?: (z: number, x: number, y: number) => string;
  }
> = {
  ISSOM_PSEUDO: {
    label: 'ISSOM / PseudO (Standar Orienteering + Kontur 5m)',
    maxZoom: 19,
    attribution:
      'ISSOM PseudO • Map data © OpenStreetMap contributors • Contours 5m Copernicus/SRTM DEM',
    buildUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
  ISSOM_STREETO: {
    label: 'ISSOM Street-O (Urban Hitam-Putih + Kontur 5m)',
    maxZoom: 19,
    attribution:
      'ISSOM Street-O • Map data © OpenStreetMap contributors • Contours 5m Copernicus/SRTM DEM',
    buildUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
  STREET: {
    label: 'Peta Jalan (OSM)',
    maxZoom: 19,
    attribution: '© OpenStreetMap contributors',
    buildUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
  TOPO: {
    label: 'Topografi (Kontur)',
    maxZoom: 17,
    attribution: '© OpenTopoMap (CC-BY-SA) • © OpenStreetMap',
    buildUrl: (z, x, y) => {
      const subs = ['a', 'b', 'c'];
      const s = subs[Math.abs(x + y) % subs.length];
      return `https://${s}.tile.opentopomap.org/${z}/${x}/${y}.png`;
    },
    fallbackUrl: (z, x, y) => `https://tile.openstreetmap.org/${z}/${x}/${y}.png`,
  },
  SATELLITE: {
    label: 'Citra Satelit (Esri)',
    maxZoom: 19,
    attribution: 'Tiles © Esri World Imagery',
    buildUrl: (z, x, y) =>
      `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`,
  },
};

function haversineMeters(
  lat1: number,
  lon1: number,
  lat2: number,
  lon2: number
): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLon / 2) *
      Math.sin(dLon / 2);
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

export function latLngToWorldPx(
  lat: number,
  lng: number,
  zoom: number
): { x: number; y: number } {
  const scale = 256 * Math.pow(2, zoom);
  const x = ((lng + 180) / 360) * scale;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const clampedSin = Math.max(-0.9999, Math.min(0.9999, sinLat));
  const y =
    (0.5 - Math.log((1 + clampedSin) / (1 - clampedSin)) / (4 * Math.PI)) * scale;
  return { x, y };
}

const tileImageCache = new Map<string, HTMLImageElement>();

export function loadTileImage(
  primaryUrl: string,
  fallbackUrl?: string
): Promise<HTMLImageElement | null> {
  if (tileImageCache.has(primaryUrl)) {
    return Promise.resolve(tileImageCache.get(primaryUrl) || null);
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    let settled = false;
    const timer = window.setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, 6500);

    img.onload = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      tileImageCache.set(primaryUrl, img);
      resolve(img);
    };
    img.onerror = () => {
      if (settled) return;
      if (fallbackUrl && fallbackUrl !== primaryUrl) {
        const fbImg = new Image();
        fbImg.crossOrigin = 'anonymous';
        fbImg.onload = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          tileImageCache.set(primaryUrl, fbImg);
          resolve(fbImg);
        };
        fbImg.onerror = () => {
          if (settled) return;
          settled = true;
          window.clearTimeout(timer);
          resolve(null);
        };
        fbImg.src = fallbackUrl;
        return;
      }
      settled = true;
      window.clearTimeout(timer);
      resolve(null);
    };
    img.src = primaryUrl;
  });
}

function formatScaleNumber(scaleDenom: number): string {
  return `1 : ${Math.round(scaleDenom).toLocaleString('id-ID')}`;
}

/**
 * Menghasilkan file PDF 1.4 dengan ukuran fisik halaman yang presisi sesuai milimeter (A5 / A4 / A3)
 * sehingga skala 1 : N tetap akurat 100% saat dibuka dan dicetak dari Adobe Reader / Chrome / Foxit.
 */
function buildPdfFromCanvasWithMm(
  canvas: HTMLCanvasElement,
  widthMm: number,
  heightMm: number
): Blob {
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  let currentOffset = 0;

  function pushString(str: string) {
    const bytes = encoder.encode(str);
    chunks.push(bytes);
    currentOffset += bytes.length;
  }

  function pushBytes(bytes: Uint8Array) {
    chunks.push(bytes);
    currentOffset += bytes.length;
  }

  function dataUrlToUint8Array(dataUrl: string): Uint8Array {
    const base64 = dataUrl.split(',')[1] || '';
    const binary = atob(base64);
    const len = binary.length;
    const bytes = new Uint8Array(len);
    for (let i = 0; i < len; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes;
  }

  // Konversi milimeter ke satuan PDF point (1 inch = 25.4 mm = 72 pt)
  const pageWidthPt = Number(((widthMm * 72) / 25.4).toFixed(2));
  const pageHeightPt = Number(((heightMm * 72) / 25.4).toFixed(2));

  const totalObjects = 5;
  const offsets: number[] = new Array(totalObjects + 1).fill(0);

  pushString('%PDF-1.4\n%\xFF\xFF\xFF\xFF\n');

  // Object 1: Catalog
  offsets[1] = currentOffset;
  pushString('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  // Object 2: Pages
  offsets[2] = currentOffset;
  pushString('2 0 obj\n<< /Type /Pages /Kids [ 3 0 R ] /Count 1 >>\nendobj\n');

  const jpegDataUrl = canvas.toDataURL('image/jpeg', 0.95);
  const jpegBytes = dataUrlToUint8Array(jpegDataUrl);

  // Object 3: Page
  offsets[3] = currentOffset;
  pushString(
    `3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [ 0 0 ${pageWidthPt} ${pageHeightPt} ] /Resources << /XObject << /Im1 5 0 R >> >> /Contents 4 0 R >>\nendobj\n`
  );

  // Object 4: Content Stream
  const contentStream = `q ${pageWidthPt} 0 0 ${pageHeightPt} 0 0 cm /Im1 Do Q`;
  offsets[4] = currentOffset;
  pushString(
    `4 0 obj\n<< /Length ${contentStream.length} >>\nstream\n${contentStream}\nendstream\nendobj\n`
  );

  // Object 5: Image XObject
  offsets[5] = currentOffset;
  pushString(
    `5 0 obj\n<< /Type /XObject /Subtype /Image /Width ${canvas.width} /Height ${canvas.height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpegBytes.length} >>\nstream\n`
  );
  pushBytes(jpegBytes);
  pushString('\nendstream\nendobj\n');

  // XREF
  const xrefOffset = currentOffset;
  pushString(`xref\n0 ${totalObjects + 1}\n`);
  pushString('0000000000 65535 f \n');
  for (let objId = 1; objId <= totalObjects; objId++) {
    const offStr = String(offsets[objId]).padStart(10, '0');
    pushString(`${offStr} 00000 n \n`);
  }

  pushString(
    `trailer\n<< /Size ${totalObjects + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`
  );

  const mergedBuffer = new ArrayBuffer(currentOffset);
  const mergedView = new Uint8Array(mergedBuffer);
  let writePos = 0;
  for (const chunk of chunks) {
    mergedView.set(chunk, writePos);
    writePos += chunk.length;
  }

  return new Blob([mergedBuffer], { type: 'application/pdf' });
}

export function OrienteeringMapPrintModal({
  course,
  onClose,
}: OrienteeringMapPrintModalProps) {
  const [paperSize, setPaperSize] = useState<MapPaperSize>('A4');
  const [orientation, setOrientation] = useState<MapPaperOrientation>('PORTRAIT');
  const [tileStyle, setTileStyle] = useState<MapPrintTileStyle>('ISSOM_PSEUDO');
  const [scalePreset, setScalePreset] = useState<MapScalePreset>('AUTO');
  const [customScaleInput, setCustomScaleInput] = useState<string>('3000');
  const [customTitle, setCustomTitle] = useState<string>(course.name || 'Peta Orienteering');
  const [showRouteLines, setShowRouteLines] = useState<boolean>(
    Boolean(course.enforceOrder)
  );
  const [showCpCodeNextToOrder, setShowCpCodeNextToOrder] = useState<boolean>(true);
  const [showNorthLines, setShowNorthLines] = useState<boolean>(true);
  const [showControlDescriptions, setShowControlDescriptions] = useState<boolean>(true);
  const [showSetupQrOnMap, setShowSetupQrOnMap] = useState<boolean>(true);

  const [isRendering, setIsRendering] = useState<boolean>(false);
  const [previewDataUrl, setPreviewDataUrl] = useState<string | null>(null);
  const [computedScaleDenom, setComputedScaleDenom] = useState<number>(5000);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);

  const sortedCheckpoints = useMemo<Checkpoint[]>(() => {
    return [...(course.checkpoints || [])].sort(
      (a, b) => (a.orderIndex || 0) - (b.orderIndex || 0)
    );
  }, [course.checkpoints]);

  const effectiveStartLocation = useMemo(() => {
    if (course.startLocation) return course.startLocation;
    if (sortedCheckpoints.length > 0) {
      return {
        latitude: sortedCheckpoints[0].latitude,
        longitude: sortedCheckpoints[0].longitude,
        name: 'START',
      };
    }
    return { latitude: -6.8586, longitude: 107.6305, name: 'START' };
  }, [course.startLocation, sortedCheckpoints]);

  const effectiveFinishLocation = useMemo(() => {
    if (course.sameStartFinishLocation && course.startLocation) {
      return course.startLocation;
    }
    if (course.finishLocation) return course.finishLocation;
    if (course.startLocation) return course.startLocation;
    if (sortedCheckpoints.length > 0) {
      const last = sortedCheckpoints[sortedCheckpoints.length - 1];
      return {
        latitude: last.latitude,
        longitude: last.longitude,
        name: 'FINISH',
      };
    }
    return effectiveStartLocation;
  }, [
    course.sameStartFinishLocation,
    course.startLocation,
    course.finishLocation,
    sortedCheckpoints,
    effectiveStartLocation,
  ]);

  const isSameStartFinish = useMemo(() => {
    if (course.sameStartFinishLocation) return true;
    if (!course.startLocation || !course.finishLocation) return false;
    return (
      haversineMeters(
        course.startLocation.latitude,
        course.startLocation.longitude,
        course.finishLocation.latitude,
        course.finishLocation.longitude
      ) < 12
    );
  }, [course.sameStartFinishLocation, course.startLocation, course.finishLocation]);

  // Render 1 halaman Peta Orienteering ke konteks 2D pada area (offsetX, offsetY, pageW, pageH)
  const renderSingleMapPageOnContext = useCallback(
    async (
      ctx: CanvasRenderingContext2D,
      offsetX: number,
      offsetY: number,
      pageWidthPx: number,
      pageHeightPx: number,
      physicalWidthMm: number,
      physicalHeightMm: number,
      setupQrImage: HTMLImageElement | null
    ): Promise<number> => {
      const pxPerMm = pageWidthPx / physicalWidthMm;
      const isCompactA5 = physicalWidthMm <= 155 || physicalHeightMm <= 155;

      // Background kertas putih bersih
      ctx.save();
      ctx.beginPath();
      ctx.rect(offsetX, offsetY, pageWidthPx, pageHeightPx);
      ctx.clip();

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(offsetX, offsetY, pageWidthPx, pageHeightPx);

      const outerPadMm = isCompactA5 ? 5.5 : 8;
      const outerPadPx = Math.round(outerPadMm * pxPerMm);
      const contentX = offsetX + outerPadPx;
      const contentY = offsetY + outerPadPx;
      const contentW = pageWidthPx - outerPadPx * 2;
      const contentH = pageHeightPx - outerPadPx * 2;

      // Bingkai luar peta orienteering
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = Math.max(2, Math.round(0.6 * pxPerMm));
      ctx.strokeRect(contentX, contentY, contentW, contentH);

      // Tinggi Header & Footer dalam mm
      const headerHeightMm = isCompactA5 ? 16 : 21;
      const headerH = Math.round(headerHeightMm * pxPerMm);

      const footerHeightMm = showControlDescriptions
        ? isCompactA5
          ? 34
          : 44
        : isCompactA5
        ? 17
        : 22;
      const footerH = Math.round(footerHeightMm * pxPerMm);

      const mapX = contentX;
      const mapY = contentY + headerH;
      const mapW = contentW;
      const mapH = Math.max(Math.round(60 * pxPerMm), contentH - headerH - footerH);
      const mapWidthMm = mapW / pxPerMm;
      const mapHeightMm = mapH / pxPerMm;

      // Kumpulkan seluruh titik koordinat (Start, CP, Finish) untuk menghitung tengah & cakupan peta
      const allPoints: Array<{ lat: number; lng: number }> = [];
      if (course.startLocation) {
        allPoints.push({
          lat: course.startLocation.latitude,
          lng: course.startLocation.longitude,
        });
      }
      sortedCheckpoints.forEach((cp) => {
        allPoints.push({ lat: cp.latitude, lng: cp.longitude });
      });
      if (course.finishLocation) {
        allPoints.push({
          lat: course.finishLocation.latitude,
          lng: course.finishLocation.longitude,
        });
      }
      if (allPoints.length === 0) {
        allPoints.push({
          lat: effectiveStartLocation.latitude,
          lng: effectiveStartLocation.longitude,
        });
      }

      let minLat = allPoints[0].lat;
      let maxLat = allPoints[0].lat;
      let minLng = allPoints[0].lng;
      let maxLng = allPoints[0].lng;
      for (const p of allPoints) {
        if (p.lat < minLat) minLat = p.lat;
        if (p.lat > maxLat) maxLat = p.lat;
        if (p.lng < minLng) minLng = p.lng;
        if (p.lng > maxLng) maxLng = p.lng;
      }

      const centerLat = (minLat + maxLat) / 2;
      const centerLng = (minLng + maxLng) / 2;

      const spanEastWestMeters = Math.max(
        140,
        haversineMeters(centerLat, minLng, centerLat, maxLng) * 1.32
      );
      const spanNorthSouthMeters = Math.max(
        140,
        haversineMeters(minLat, centerLng, maxLat, centerLng) * 1.32
      );

      // Hitung Skala Peta (1 : scaleDenom)
      let scaleDenom = 5000;
      if (scalePreset === 'AUTO') {
        const requiredScaleX = (spanEastWestMeters * 1000) / Math.max(40, mapWidthMm);
        const requiredScaleY = (spanNorthSouthMeters * 1000) / Math.max(40, mapHeightMm);
        const rawScale = Math.max(requiredScaleX, requiredScaleY, 1500);
        const niceScales = [
          1500, 2000, 2500, 3000, 4000, 5000, 7500, 10000, 12500, 15000, 20000, 25000,
        ];
        scaleDenom =
          niceScales.find((s) => s >= rawScale) ||
          Math.ceil(rawScale / 1000) * 1000;
      } else if (scalePreset === 'CUSTOM') {
        const parsedCustom = Math.round(Number(customScaleInput) || 5000);
        scaleDenom = Math.max(500, Math.min(100000, parsedCustom));
      } else {
        scaleDenom = Number(scalePreset) || 5000;
      }

      // Pada skala 1:scaleDenom, 1 mm di kertas = (scaleDenom / 1000) meter di dunia nyata
      const groundMetersPerMm = scaleDenom / 1000;
      const groundMetersPerCanvasPx = groundMetersPerMm / pxPerMm;

      // Pilih level zoom tile yang paling tajam untuk resolusi cetak
      const tileCfg = TILE_SOURCES[tileStyle];
      const equatorMeters = 40075016.686;
      const cosLat = Math.cos((centerLat * Math.PI) / 180);
      const idealZoom = Math.log2(
        (equatorMeters * cosLat) / (256 * groundMetersPerCanvasPx)
      );
      const tileZoom = Math.max(
        10,
        Math.min(tileCfg.maxZoom, Math.round(idealZoom))
      );

      const tileMetersPerTilePx =
        (equatorMeters * cosLat) / (256 * Math.pow(2, tileZoom));
      // Faktor skala dari piksel tile Web Mercator ke piksel kanvas cetak agar skala 1:N akurat 100%
      const tilePxToCanvasPx = tileMetersPerTilePx / groundMetersPerCanvasPx;

      const centerWorld = latLngToWorldPx(centerLat, centerLng, tileZoom);
      const halfSpanWorldW = mapW / (2 * tilePxToCanvasPx);
      const halfSpanWorldH = mapH / (2 * tilePxToCanvasPx);

      const minWorldX = centerWorld.x - halfSpanWorldW;
      const maxWorldX = centerWorld.x + halfSpanWorldW;
      const minWorldY = centerWorld.y - halfSpanWorldH;
      const maxWorldY = centerWorld.y + halfSpanWorldH;

      const minTileX = Math.floor(minWorldX / 256);
      const maxTileX = Math.floor(maxWorldX / 256);
      const minTileY = Math.floor(minWorldY / 256);
      const maxTileY = Math.floor(maxWorldY / 256);

      const worldToCanvas = (lat: number, lng: number) => {
        const w = latLngToWorldPx(lat, lng, tileZoom);
        return {
          x: mapX + mapW / 2 + (w.x - centerWorld.x) * tilePxToCanvasPx,
          y: mapY + mapH / 2 + (w.y - centerWorld.y) * tilePxToCanvasPx,
        };
      };

      // ======================================================================
      // 1. GAMBAR KANVAS PETA + TILE + GARIS UTARA + SIMBOL IOF OVERPRINT
      // ======================================================================
      ctx.save();
      ctx.beginPath();
      ctx.rect(mapX, mapY, mapW, mapH);
      ctx.clip();

      ctx.fillStyle = '#f1f5f9';
      ctx.fillRect(mapX, mapY, mapW, mapH);

      let vectorRendered = false;
      if (tileStyle === 'ISSOM_PSEUDO' || tileStyle === 'ISSOM_STREETO') {
        vectorRendered = await renderIssomVectorMapOnContext(
          ctx,
          tileStyle,
          mapX,
          mapY,
          mapW,
          mapH,
          pxPerMm,
          centerLat,
          centerLng,
          minLat,
          maxLat,
          minLng,
          maxLng,
          tileZoom,
          tilePxToCanvasPx,
          worldToCanvas
        );
      }

      if (!vectorRendered) {
        const tileTasks: Array<
          Promise<{ img: HTMLImageElement | null; tx: number; ty: number }>
        > = [];
        const maxTileCount = 120;
        let count = 0;
        for (let tx = minTileX; tx <= maxTileX; tx++) {
          for (let ty = minTileY; ty <= maxTileY; ty++) {
            if (count >= maxTileCount) break;
            count++;
            const url = tileCfg.buildUrl(tileZoom, tx, ty);
            const fb = tileCfg.fallbackUrl
              ? tileCfg.fallbackUrl(tileZoom, tx, ty)
              : undefined;
            tileTasks.push(
              loadTileImage(url, fb).then((img) => ({ img, tx, ty }))
            );
          }
        }

        const loadedTiles = await Promise.all(tileTasks);
        const drawTileSize = 256 * tilePxToCanvasPx;
        for (const item of loadedTiles) {
          const drawX =
            mapX + mapW / 2 + (item.tx * 256 - centerWorld.x) * tilePxToCanvasPx;
          const drawY =
            mapY + mapH / 2 + (item.ty * 256 - centerWorld.y) * tilePxToCanvasPx;
          if (item.img) {
            ctx.drawImage(
              item.img,
              drawX,
              drawY,
              drawTileSize + 0.8,
              drawTileSize + 0.8
            );
          }
        }
      }

      // Garis Utara Magnetik (Magnetic North Lines) berjarak tiap 30mm di kertas
      if (showNorthLines) {
        const spacingPx = 30 * pxPerMm;
        ctx.save();
        ctx.strokeStyle =
          tileStyle === 'SATELLITE'
            ? 'rgba(56, 189, 248, 0.45)'
            : 'rgba(147, 51, 234, 0.32)';
        ctx.lineWidth = Math.max(1, Math.round(0.25 * pxPerMm));
        const startLineX =
          mapX + ((mapW / 2) % spacingPx);
        for (let x = startLineX; x < mapX + mapW; x += spacingPx) {
          ctx.beginPath();
          ctx.moveTo(x, mapY);
          ctx.lineTo(x, mapY + mapH);
          ctx.stroke();

          // Tanda panah kecil N di bagian atas garis utara
          const arrowY = mapY + Math.round(4.5 * pxPerMm);
          const arrowHalf = Math.round(1.4 * pxPerMm);
          ctx.beginPath();
          ctx.moveTo(x - arrowHalf, arrowY + arrowHalf * 1.5);
          ctx.lineTo(x, arrowY);
          ctx.lineTo(x + arrowHalf, arrowY + arrowHalf * 1.5);
          ctx.stroke();
        }
        ctx.restore();
      }

      // Simbol Overprint Standar IOF Orienteering (Magenta/Ungu #c026d3 dengan Halo Putih)
      const iofMagenta = '#c026d3';
      const symbolRadiusPx = Math.round((isCompactA5 ? 3.2 : 3.8) * pxPerMm);
      const strokeWidthPx = Math.max(2.5, Math.round(0.75 * pxPerMm));

      const startPt = worldToCanvas(
        effectiveStartLocation.latitude,
        effectiveStartLocation.longitude
      );
      const finishPt = worldToCanvas(
        effectiveFinishLocation.latitude,
        effectiveFinishLocation.longitude
      );
      const cpCanvasPts = sortedCheckpoints.map((cp) => ({
        cp,
        pt: worldToCanvas(cp.latitude, cp.longitude),
      }));

      // Garis Penghubung Rute Antar-Pos (Dipotong pada tepi lingkaran simbol sesuai standar IOF)
      if (showRouteLines && cpCanvasPts.length > 0) {
        const routeNodes: Array<{ x: number; y: number }> = [
          startPt,
          ...cpCanvasPts.map((item) => item.pt),
          finishPt,
        ];
        const cutGap = symbolRadiusPx + Math.round(0.9 * pxPerMm);
        ctx.save();
        for (let i = 0; i < routeNodes.length - 1; i++) {
          const a = routeNodes[i];
          const b = routeNodes[i + 1];
          const dx = b.x - a.x;
          const dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          if (dist > cutGap * 2.3) {
            const ux = dx / dist;
            const uy = dy / dist;
            const x1 = a.x + ux * cutGap;
            const y1 = a.y + uy * cutGap;
            const x2 = b.x - ux * cutGap;
            const y2 = b.y - uy * cutGap;

            // Halo putih tipis
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = 'rgba(255,255,255,0.85)';
            ctx.lineWidth = strokeWidthPx + 2.5;
            ctx.stroke();

            // Garis Magenta IOF
            ctx.beginPath();
            ctx.moveTo(x1, y1);
            ctx.lineTo(x2, y2);
            ctx.strokeStyle = iofMagenta;
            ctx.lineWidth = strokeWidthPx;
            ctx.stroke();
          }
        }
        ctx.restore();
      }

      // Gambar Lingkaran Pos Kontrol (⭕) + Nomor Urut / Kode CP
      cpCanvasPts.forEach(({ cp, pt }, index) => {
        const orderNum = cp.orderIndex ?? index + 1;
        ctx.save();
        // Halo putih luar
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, symbolRadiusPx, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.lineWidth = strokeWidthPx + 3;
        ctx.stroke();

        // Lingkaran Magenta IOF
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, symbolRadiusPx, 0, Math.PI * 2);
        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = strokeWidthPx;
        ctx.stroke();

        // Titik pusat mikro
        ctx.beginPath();
        ctx.arc(pt.x, pt.y, Math.max(1.5, strokeWidthPx * 0.45), 0, Math.PI * 2);
        ctx.fillStyle = iofMagenta;
        ctx.fill();

        // Label angka pos dengan outline putih tegas
        const labelText =
          showCpCodeNextToOrder && cp.code && cp.code !== String(orderNum)
            ? `${orderNum} (${cp.code})`
            : String(orderNum);
        const fontPx = Math.round((isCompactA5 ? 3.1 : 3.6) * pxPerMm);
        ctx.font = `900 ${fontPx}px sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        const labelX = pt.x + symbolRadiusPx + Math.round(1.4 * pxPerMm);
        const labelY = pt.y - Math.round(0.8 * pxPerMm);

        ctx.lineWidth = Math.max(3, Math.round(1.1 * pxPerMm));
        ctx.strokeStyle = 'rgba(255,255,255,0.96)';
        ctx.strokeText(labelText, labelX, labelY);
        ctx.fillStyle = '#86198f';
        ctx.fillText(labelText, labelX, labelY);
        ctx.restore();
      });

      // Gambar Simbol Finish (Lingkaran Ganda Konsentris ◎)
      {
        ctx.save();
        const outerR = symbolRadiusPx * 1.18;
        const innerR = symbolRadiusPx * 0.72;

        ctx.beginPath();
        ctx.arc(finishPt.x, finishPt.y, outerR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.lineWidth = strokeWidthPx + 3;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(finishPt.x, finishPt.y, innerR, 0, Math.PI * 2);
        ctx.strokeStyle = 'rgba(255,255,255,0.92)';
        ctx.lineWidth = strokeWidthPx + 2.5;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(finishPt.x, finishPt.y, outerR, 0, Math.PI * 2);
        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = strokeWidthPx;
        ctx.stroke();

        ctx.beginPath();
        ctx.arc(finishPt.x, finishPt.y, innerR, 0, Math.PI * 2);
        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = strokeWidthPx;
        ctx.stroke();
        ctx.restore();
      }

      // Gambar Simbol Start (Segitiga Sama Sisi 🔺, mengarah ke CP1 jika ada)
      {
        ctx.save();
        const triR = symbolRadiusPx * 1.28;
        let angleRad = -Math.PI / 2;
        if (cpCanvasPts.length > 0) {
          const dx = cpCanvasPts[0].pt.x - startPt.x;
          const dy = cpCanvasPts[0].pt.y - startPt.y;
          if (Math.hypot(dx, dy) > 5) {
            angleRad = Math.atan2(dy, dx);
          }
        }
        const p1 = {
          x: startPt.x + triR * Math.cos(angleRad),
          y: startPt.y + triR * Math.sin(angleRad),
        };
        const p2 = {
          x: startPt.x + triR * Math.cos(angleRad + (2 * Math.PI) / 3),
          y: startPt.y + triR * Math.sin(angleRad + (2 * Math.PI) / 3),
        };
        const p3 = {
          x: startPt.x + triR * Math.cos(angleRad - (2 * Math.PI) / 3),
          y: startPt.y + triR * Math.sin(angleRad - (2 * Math.PI) / 3),
        };

        ctx.beginPath();
        ctx.moveTo(p1.x, p1.y);
        ctx.lineTo(p2.x, p2.y);
        ctx.lineTo(p3.x, p3.y);
        ctx.closePath();
        ctx.lineJoin = 'round';
        ctx.strokeStyle = 'rgba(255,255,255,0.94)';
        ctx.lineWidth = strokeWidthPx + 3.2;
        ctx.stroke();

        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = strokeWidthPx;
        ctx.stroke();
        ctx.restore();
      }

      // Kompas Panah Utara (N) di Pojok Kanan Atas Kanvas Peta
      if (showNorthLines) {
        const compR = Math.round((isCompactA5 ? 5.2 : 6.5) * pxPerMm);
        const compX = mapX + mapW - compR - Math.round(3.5 * pxPerMm);
        const compY = mapY + compR + Math.round(3.5 * pxPerMm);

        ctx.save();
        ctx.beginPath();
        ctx.arc(compX, compY, compR, 0, Math.PI * 2);
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fill();
        ctx.lineWidth = Math.max(1.5, Math.round(0.45 * pxPerMm));
        ctx.strokeStyle = '#0f172a';
        ctx.stroke();

        // Jarum Utara Merah/Oranye
        ctx.beginPath();
        ctx.moveTo(compX, compY - compR * 0.72);
        ctx.lineTo(compX - compR * 0.24, compY + compR * 0.15);
        ctx.lineTo(compX + compR * 0.24, compY + compR * 0.15);
        ctx.closePath();
        ctx.fillStyle = '#dc2626';
        ctx.fill();

        // Huruf N
        ctx.fillStyle = '#0f172a';
        ctx.font = `900 ${Math.round(compR * 0.52)}px sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText('N', compX, compY + compR * 0.52);
        ctx.restore();
      }

      // Kotak Scale Bar (Batang Pengukur Jarak Meter) di Pojok Kiri Bawah Kanvas Peta
      {
        const candidateBarMeters = [50, 100, 150, 200, 250, 300, 400, 500, 750, 1000];
        const targetBarMm = isCompactA5 ? 28 : 38;
        const idealBarMeters = targetBarMm * groundMetersPerMm;
        const barMeters =
          candidateBarMeters.find((m) => m >= idealBarMeters * 0.75) || 200;
        const barWidthMm = barMeters / groundMetersPerMm;
        const barWidthPx = barWidthMm * pxPerMm;

        const boxPadPx = Math.round(2.2 * pxPerMm);
        const boxW = barWidthPx + boxPadPx * 2.6;
        const boxH = Math.round((isCompactA5 ? 9.5 : 11) * pxPerMm);
        const boxX = mapX + Math.round(3 * pxPerMm);
        const boxY = mapY + mapH - boxH - Math.round(3 * pxPerMm);

        ctx.save();
        ctx.fillStyle = 'rgba(255,255,255,0.92)';
        ctx.fillRect(boxX, boxY, boxW, boxH);
        ctx.strokeStyle = '#0f172a';
        ctx.lineWidth = Math.max(1, Math.round(0.35 * pxPerMm));
        ctx.strokeRect(boxX, boxY, boxW, boxH);

        const barX = boxX + boxPadPx * 1.2;
        const barY = boxY + Math.round(boxH * 0.48);
        const barH = Math.max(4, Math.round(1.5 * pxPerMm));

        // 2 segmen hitam-putih bergantian
        const halfW = barWidthPx / 2;
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(barX, barY, halfW, barH);
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(barX + halfW, barY, halfW, barH);
        ctx.strokeRect(barX, barY, barWidthPx, barH);

        const fontScalePx = Math.round((isCompactA5 ? 2.1 : 2.4) * pxPerMm);
        ctx.fillStyle = '#0f172a';
        ctx.font = `800 ${fontScalePx}px monospace`;
        ctx.textBaseline = 'bottom';
        ctx.textAlign = 'left';
        ctx.fillText('0', barX, barY - 2);
        ctx.textAlign = 'center';
        ctx.fillText(`${Math.round(barMeters / 2)}m`, barX + halfW, barY - 2);
        ctx.textAlign = 'right';
        ctx.fillText(`${barMeters}m`, barX + barWidthPx, barY - 2);

        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        ctx.font = `700 ${Math.round(fontScalePx * 0.88)}px sans-serif`;
        ctx.fillStyle = '#334155';
        ctx.fillText(
          `Skala ${formatScaleNumber(scaleDenom)}`,
          barX,
          barY + barH + 2
        );
        ctx.restore();
      }

      // Kredit sumber peta di pojok kanan bawah kanvas peta
      {
        ctx.save();
        const attrFontPx = Math.round(1.9 * pxPerMm);
        ctx.font = `600 ${attrFontPx}px sans-serif`;
        const attrText = tileCfg.attribution;
        const tw = ctx.measureText(attrText).width;
        const pad = Math.round(1.4 * pxPerMm);
        const attrBoxH = attrFontPx + pad * 1.5;
        ctx.fillStyle = 'rgba(255,255,255,0.85)';
        ctx.fillRect(
          mapX + mapW - tw - pad * 2.5,
          mapY + mapH - attrFontPx - pad * 2,
          tw + pad * 2,
          attrBoxH
        );
        ctx.fillStyle = '#334155';
        ctx.textAlign = 'right';
        ctx.textBaseline = 'bottom';
        ctx.fillText(
          attrText,
          mapX + mapW - pad * 1.4,
          mapY + mapH - pad * 0.7
        );

        // Jika Tabel Deskripsi Pos disembunyikan namun Setup QR dicentang, tampilkan Kotak Setup QR di pojok kanan bawah kanvas peta
        if (!showControlDescriptions && showSetupQrOnMap && setupQrImage) {
          const qrBoxW = Math.round((isCompactA5 ? 23 : 29) * pxPerMm);
          const qrBoxH = Math.round((isCompactA5 ? 26 : 33) * pxPerMm);
          const qrX = mapX + mapW - qrBoxW - Math.round(3 * pxPerMm);
          const qrY =
            mapY + mapH - attrBoxH - qrBoxH - Math.round(2.5 * pxPerMm);

          ctx.fillStyle = 'rgba(255,255,255,0.96)';
          ctx.fillRect(qrX, qrY, qrBoxW, qrBoxH);
          ctx.strokeStyle = '#0f172a';
          ctx.lineWidth = Math.max(1.5, Math.round(0.4 * pxPerMm));
          ctx.strokeRect(qrX, qrY, qrBoxW, qrBoxH);

          const qrImgSize = Math.min(
            qrBoxW - Math.round(2.8 * pxPerMm),
            qrBoxH - Math.round(5.4 * pxPerMm)
          );
          ctx.drawImage(
            setupQrImage,
            qrX + (qrBoxW - qrImgSize) / 2,
            qrY + Math.round(1.3 * pxPerMm),
            qrImgSize,
            qrImgSize
          );

          ctx.fillStyle = '#0f172a';
          ctx.font = `900 ${Math.round((isCompactA5 ? 1.85 : 2.1) * pxPerMm)}px monospace`;
          ctx.textAlign = 'center';
          ctx.textBaseline = 'bottom';
          ctx.fillText(
            'SETUP QR',
            qrX + qrBoxW / 2,
            qrY + qrBoxH - Math.round(0.9 * pxPerMm)
          );
        }

        ctx.restore();
      }

      ctx.restore(); // Selesai clip kanvas peta

      // Garis pembatas bingkai peta
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = Math.max(1.5, Math.round(0.45 * pxPerMm));
      ctx.strokeRect(mapX, mapY, mapW, mapH);

      // ======================================================================
      // 2. HEADER PETA ORIENTEERING (NAMA PETA, SKALA, LOKASI, INFO LINTASAN)
      // ======================================================================
      {
        ctx.save();
        ctx.fillStyle = '#0f172a';
        ctx.fillRect(contentX, contentY, contentW, headerH);

        const padX = Math.round(3.5 * pxPerMm);
        const titleFontPx = Math.round((isCompactA5 ? 4.4 : 5.6) * pxPerMm);
        const subFontPx = Math.round((isCompactA5 ? 2.4 : 2.9) * pxPerMm);

        // Kiri: Brand + Judul Peta + Lokasi & Tanggal
        ctx.fillStyle = '#fbbf24';
        ctx.font = `800 ${Math.round(subFontPx * 0.88)}px monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'top';
        const raceModeText =
          course.raceMode === CourseRaceMode.RELAY
            ? `ESTAFET RELAY (${course.relaySubTeamCount || 3} SUB-TEAM)`
            : course.enforceOrder
            ? 'POINT-TO-POINT (WAJIB BERURUTAN)'
            : 'SCORE-O (URUTAN BEBAS)';
        ctx.fillText(
          `ORIENTRA • PETA ORIENTEERING RESMI • ${raceModeText}`,
          contentX + padX,
          contentY + Math.round(1.8 * pxPerMm)
        );

        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${titleFontPx}px sans-serif`;
        const mapTitle = (customTitle || course.name || 'Peta Orienteering').trim();
        ctx.fillText(
          mapTitle,
          contentX + padX,
          contentY + Math.round((isCompactA5 ? 4.8 : 6.0) * pxPerMm)
        );

        const dateStr = course.date
          ? new Date(course.date).toLocaleDateString('id-ID', {
              day: '2-digit',
              month: 'short',
              year: 'numeric',
            })
          : '-';
        const timeLimitLabel =
          course.durationMinutes && course.durationMinutes > 0
            ? `${course.durationMinutes} Menit`
            : 'Tanpa Batas Waktu';
        const subLine = [
          course.locationName ? `Lokasi: ${course.locationName}` : null,
          `Tanggal: ${dateStr}`,
          `Total Pos: ${sortedCheckpoints.length} CP`,
          `Waktu: ${timeLimitLabel}`,
        ]
          .filter(Boolean)
          .join('  •  ');

        ctx.fillStyle = '#cbd5e1';
        ctx.font = `600 ${subFontPx}px sans-serif`;
        ctx.fillText(
          subLine,
          contentX + padX,
          contentY + headerH - Math.round((isCompactA5 ? 4.2 : 5.2) * pxPerMm)
        );

        // Kanan: Kotak Skala Peta & Ukuran Kertas
        const scaleBoxW = Math.round((isCompactA5 ? 36 : 46) * pxPerMm);
        const scaleBoxH = headerH - Math.round(3.6 * pxPerMm);
        const scaleBoxX =
          contentX + contentW - scaleBoxW - Math.round(2.2 * pxPerMm);
        const scaleBoxY = contentY + Math.round(1.8 * pxPerMm);

        ctx.fillStyle = '#1e293b';
        ctx.fillRect(scaleBoxX, scaleBoxY, scaleBoxW, scaleBoxH);
        ctx.strokeStyle = '#fbbf24';
        ctx.lineWidth = Math.max(1.5, Math.round(0.4 * pxPerMm));
        ctx.strokeRect(scaleBoxX, scaleBoxY, scaleBoxW, scaleBoxH);

        ctx.fillStyle = '#fbbf24';
        ctx.font = `800 ${Math.round(subFontPx * 0.85)}px monospace`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'top';
        const paperBadge =
          paperSize === 'A5_2UP_A4' ? 'A5 (Cetak A4)' : paperSize;
        ctx.fillText(
          `SKALA PETA (${paperBadge})`,
          scaleBoxX + scaleBoxW / 2,
          scaleBoxY + Math.round(1.4 * pxPerMm)
        );

        ctx.fillStyle = '#ffffff';
        ctx.font = `900 ${Math.round((isCompactA5 ? 3.8 : 4.8) * pxPerMm)}px monospace`;
        ctx.textBaseline = 'middle';
        ctx.fillText(
          formatScaleNumber(scaleDenom),
          scaleBoxX + scaleBoxW / 2,
          scaleBoxY + scaleBoxH * 0.63
        );
        ctx.restore();
      }

      // ======================================================================
      // 3. FOOTER: LEGENDA SIMBOL PETA + TABEL CONTROL DESCRIPTION + SETUP QR
      // ======================================================================
      {
        const footerX = contentX;
        const footerY = mapY + mapH;
        const footerW = contentW;

        ctx.save();
        ctx.fillStyle = '#f8fafc';
        ctx.fillRect(footerX, footerY, footerW, footerH);

        const padPx = Math.round(2.6 * pxPerMm);
        const legendBarH = Math.round((isCompactA5 ? 11.5 : 13.5) * pxPerMm);

        // Baris Atas Footer: Legenda Simbol Standar IOF Orienteering
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(footerX, footerY, footerW, legendBarH);
        ctx.strokeStyle = '#cbd5e1';
        ctx.lineWidth = Math.max(1, Math.round(0.3 * pxPerMm));
        ctx.beginPath();
        ctx.moveTo(footerX, footerY + legendBarH);
        ctx.lineTo(footerX + footerW, footerY + legendBarH);
        ctx.stroke();

        const legCenterY = footerY + legendBarH / 2;
        const legFontPx = Math.round((isCompactA5 ? 2.25 : 2.65) * pxPerMm);
        let cursorX = footerX + padPx;

        ctx.fillStyle = '#0f172a';
        ctx.font = `900 ${legFontPx}px monospace`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';
        ctx.fillText('LEGENDA IOF:', cursorX, legCenterY);
        cursorX += ctx.measureText('LEGENDA IOF:').width + Math.round(3.5 * pxPerMm);

        // Item 1: Segitiga Start
        const symR = Math.round((isCompactA5 ? 2.1 : 2.5) * pxPerMm);
        ctx.beginPath();
        ctx.moveTo(cursorX + symR, legCenterY - symR);
        ctx.lineTo(cursorX, legCenterY + symR * 0.85);
        ctx.lineTo(cursorX + symR * 2, legCenterY + symR * 0.85);
        ctx.closePath();
        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = Math.max(2, Math.round(0.55 * pxPerMm));
        ctx.stroke();
        cursorX += symR * 2 + Math.round(1.5 * pxPerMm);

        ctx.fillStyle = '#1e293b';
        ctx.font = `700 ${legFontPx}px sans-serif`;
        const startLegendLabel = isSameStartFinish
          ? 'Start / Finish (Lokasi Sama)'
          : 'Start (Segitiga)';
        ctx.fillText(startLegendLabel, cursorX, legCenterY);
        cursorX +=
          ctx.measureText(startLegendLabel).width + Math.round(4.5 * pxPerMm);

        // Item 2: Lingkaran Pos CP
        ctx.beginPath();
        ctx.arc(cursorX + symR, legCenterY, symR, 0, Math.PI * 2);
        ctx.strokeStyle = iofMagenta;
        ctx.lineWidth = Math.max(2, Math.round(0.55 * pxPerMm));
        ctx.stroke();
        cursorX += symR * 2 + Math.round(1.5 * pxPerMm);

        const cpLegendLabel = 'Pos Kontrol (CP)';
        ctx.fillText(cpLegendLabel, cursorX, legCenterY);
        cursorX +=
          ctx.measureText(cpLegendLabel).width + Math.round(4.5 * pxPerMm);

        // Item 3: Lingkaran Ganda Finish
        ctx.beginPath();
        ctx.arc(cursorX + symR, legCenterY, symR * 1.1, 0, Math.PI * 2);
        ctx.strokeStyle = iofMagenta;
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(cursorX + symR, legCenterY, symR * 0.62, 0, Math.PI * 2);
        ctx.stroke();
        cursorX += symR * 2.2 + Math.round(1.5 * pxPerMm);

        const finLegendLabel = 'Finish (Lingkaran Ganda)';
        ctx.fillText(finLegendLabel, cursorX, legCenterY);
        cursorX +=
          ctx.measureText(finLegendLabel).width + Math.round(4.5 * pxPerMm);

        // Item 4: Garis Utara Magnetik
        ctx.beginPath();
        ctx.moveTo(cursorX, legCenterY + symR);
        ctx.lineTo(cursorX, legCenterY - symR);
        ctx.strokeStyle = '#9333ea';
        ctx.lineWidth = Math.max(1.5, Math.round(0.4 * pxPerMm));
        ctx.stroke();
        cursorX += Math.round(1.8 * pxPerMm);
        ctx.fillText('Utara Magnetik (N)', cursorX, legCenterY);

        // Bagian Bawah Footer: Tabel Control Description (Deskripsi Pos) + Opsional Setup QR
        if (showControlDescriptions) {
          const tableAreaY = footerY + legendBarH + Math.round(1.5 * pxPerMm);
          const tableAreaH =
            footerH - legendBarH - Math.round(3.0 * pxPerMm);
          const qrBoxWidthPx =
            showSetupQrOnMap && setupQrImage
              ? Math.min(
                  tableAreaH + Math.round(2 * pxPerMm),
                  Math.round((isCompactA5 ? 24 : 31) * pxPerMm)
                )
              : 0;
          const tableW =
            footerW -
            padPx * 2 -
            (qrBoxWidthPx > 0 ? qrBoxWidthPx + Math.round(2.5 * pxPerMm) : 0);
          const tableX = footerX + padPx;

          // Judul Control Description Sheet
          const headFontPx = Math.round((isCompactA5 ? 2.1 : 2.5) * pxPerMm);
          ctx.fillStyle = '#0f172a';
          ctx.font = `900 ${headFontPx}px monospace`;
          ctx.textAlign = 'left';
          ctx.textBaseline = 'top';
          ctx.fillText(
            `TABEL DESKRIPSI POS KONTROL (CONTROL DESCRIPTIONS — ${sortedCheckpoints.length} POS):`,
            tableX,
            tableAreaY
          );

          const gridTopY = tableAreaY + headFontPx + Math.round(1.2 * pxPerMm);
          const gridH = Math.max(
            Math.round(10 * pxPerMm),
            tableAreaH - headFontPx - Math.round(1.5 * pxPerMm)
          );

          // Buat daftar baris: START, semua CP, FINISH
          const descItems: Array<{
            badge: string;
            code: string;
            pointsLabel: string;
            desc: string;
          }> = [
            {
              badge: '🔺',
              code: isSameStartFinish ? 'START/FIN' : 'START',
              pointsLabel: '-',
              desc: effectiveStartLocation.name || 'Titik Keberangkatan',
            },
            ...sortedCheckpoints.map((cp, idx) => ({
              badge: `#${cp.orderIndex ?? idx + 1}`,
              code: cp.code,
              pointsLabel: course.scoringEnabled ? `${cp.points}p` : '-',
              desc:
                cp.name ||
                `${cp.latitude.toFixed(4)}, ${cp.longitude.toFixed(4)}`,
            })),
          ];
          if (!isSameStartFinish) {
            descItems.push({
              badge: '◎',
              code: 'FINISH',
              pointsLabel: '-',
              desc: effectiveFinishLocation.name || 'Garis Akhir',
            });
          }

          const numCols = isCompactA5 ? 2 : 3;
          const maxRowsPerCol = Math.max(
            3,
            Math.min(6, Math.ceil(descItems.length / numCols))
          );
          const visibleItems = descItems.slice(0, numCols * maxRowsPerCol);
          const colW = tableW / numCols;
          const rowH = gridH / maxRowsPerCol;
          const cellFontPx = Math.round((isCompactA5 ? 1.95 : 2.3) * pxPerMm);

          visibleItems.forEach((item, idx) => {
            const colIdx = Math.floor(idx / maxRowsPerCol);
            const rowIdx = idx % maxRowsPerCol;
            const cellX = tableX + colIdx * colW;
            const cellY = gridTopY + rowIdx * rowH;

            ctx.fillStyle = rowIdx % 2 === 0 ? '#ffffff' : '#f1f5f9';
            ctx.fillRect(
              cellX,
              cellY,
              colW - Math.round(1 * pxPerMm),
              rowH - 1
            );
            ctx.strokeStyle = '#cbd5e1';
            ctx.lineWidth = 1;
            ctx.strokeRect(
              cellX,
              cellY,
              colW - Math.round(1 * pxPerMm),
              rowH - 1
            );

            const textY = cellY + rowH / 2;
            ctx.textBaseline = 'middle';
            ctx.textAlign = 'left';

            ctx.fillStyle = '#a21caf';
            ctx.font = `900 ${cellFontPx}px monospace`;
            const prefix = `${item.badge} ${item.code}`;
            ctx.fillText(prefix, cellX + Math.round(1.2 * pxPerMm), textY);

            const prefixW =
              ctx.measureText(prefix).width + Math.round(2.2 * pxPerMm);
            ctx.fillStyle = '#334155';
            ctx.font = `600 ${cellFontPx}px sans-serif`;
            const rawDesc =
              item.pointsLabel !== '-'
                ? `[${item.pointsLabel}] ${item.desc}`
                : item.desc;
            const maxChars = isCompactA5 ? 18 : 22;
            const clippedDesc =
              rawDesc.length > maxChars
                ? `${rawDesc.slice(0, maxChars - 1)}…`
                : rawDesc;
            ctx.fillText(clippedDesc, cellX + prefixW, textY);
          });

          // Kotak Setup QR Kecil di Pojok Kanan Bawah
          if (qrBoxWidthPx > 0 && setupQrImage) {
            const qrX = footerX + footerW - padPx - qrBoxWidthPx;
            const qrY = tableAreaY;
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(qrX, qrY, qrBoxWidthPx, tableAreaH);
            ctx.strokeStyle = '#0f172a';
            ctx.lineWidth = Math.max(1, Math.round(0.35 * pxPerMm));
            ctx.strokeRect(qrX, qrY, qrBoxWidthPx, tableAreaH);

            const qrImgSize = Math.min(
              qrBoxWidthPx - Math.round(3 * pxPerMm),
              tableAreaH - Math.round(5.5 * pxPerMm)
            );
            ctx.drawImage(
              setupQrImage,
              qrX + (qrBoxWidthPx - qrImgSize) / 2,
              qrY + Math.round(1.2 * pxPerMm),
              qrImgSize,
              qrImgSize
            );

            ctx.fillStyle = '#0f172a';
            ctx.font = `800 ${Math.round(1.85 * pxPerMm)}px monospace`;
            ctx.textAlign = 'center';
            ctx.textBaseline = 'bottom';
            ctx.fillText(
              'SETUP QR',
              qrX + qrBoxWidthPx / 2,
              qrY + tableAreaH - Math.round(0.8 * pxPerMm)
            );
          }
        }

        ctx.restore();
      }

      ctx.restore();
      return scaleDenom;
    },
    [
      course,
      sortedCheckpoints,
      effectiveStartLocation,
      effectiveFinishLocation,
      isSameStartFinish,
      scalePreset,
      customScaleInput,
      tileStyle,
      customTitle,
      paperSize,
      showNorthLines,
      showRouteLines,
      showCpCodeNextToOrder,
      showControlDescriptions,
      showSetupQrOnMap,
    ]
  );

  // Render penuh kanvas (baik 1 lembar A5/A4/A3 maupun 2-up A5 di dalam 1 lembar A4)
  const generatePrintableMapCanvas = useCallback(async () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    setIsRendering(true);

    try {
      let setupQrImage: HTMLImageElement | null = null;
      const setupQrPayload =
        course.setupQrCode || (course.id ? `BARAKA:SETUP:${course.id}` : '');
      if (showSetupQrOnMap && setupQrPayload) {
        try {
          const qrDataUrl = await QRCode.toDataURL(setupQrPayload, {
            width: 260,
            margin: 1,
            errorCorrectionLevel: 'M',
          });
          setupQrImage = await loadTileImage(qrDataUrl);
        } catch {
          setupQrImage = null;
        }
      }

      // Resolusi piksel per milimeter (~7.5 px/mm ≈ 190 DPI untuk A3, ~8.5 px/mm ≈ 216 DPI untuk A4/A5 agar tajam & ringan)
      const pxPerMm = paperSize === 'A3' ? 7.2 : 8.5;

      if (paperSize === 'A5_2UP_A4') {
        // 2 Peta A5 di dalam 1 Lembar Kertas A4:
        // - Jika A5 Portrait (148 x 210 mm) -> Kertas A4 dipasang Landscape (297 x 210 mm), 2 peta A5 berdampingan Kiri & Kanan
        // - Jika A5 Landscape (210 x 148 mm) -> Kertas A4 dipasang Portrait (210 x 297 mm), 2 peta A5 bertumpuk Atas & Bawah
        const a5W =
          orientation === 'PORTRAIT'
            ? PAPER_DIMENSIONS_MM.A5.widthMm
            : PAPER_DIMENSIONS_MM.A5.heightMm;
        const a5H =
          orientation === 'PORTRAIT'
            ? PAPER_DIMENSIONS_MM.A5.heightMm
            : PAPER_DIMENSIONS_MM.A5.widthMm;

        const sheetWidthMm =
          orientation === 'PORTRAIT'
            ? PAPER_DIMENSIONS_MM.A4.heightMm
            : PAPER_DIMENSIONS_MM.A4.widthMm;
        const sheetHeightMm =
          orientation === 'PORTRAIT'
            ? PAPER_DIMENSIONS_MM.A4.widthMm
            : PAPER_DIMENSIONS_MM.A4.heightMm;

        const sheetW = Math.round(sheetWidthMm * pxPerMm);
        const sheetH = Math.round(sheetHeightMm * pxPerMm);
        canvas.width = sheetW;
        canvas.height = sheetH;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, sheetW, sheetH);

        const singleW = Math.round(a5W * pxPerMm);
        const singleH = Math.round(a5H * pxPerMm);

        // Render Peta A5 Pertama, lalu salin ke paruh kedua kertas A4 agar 2x lebih cepat & identik
        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = singleW;
        tempCanvas.height = singleH;
        const tempCtx = tempCanvas.getContext('2d');
        if (tempCtx) {
          const usedScale = await renderSingleMapPageOnContext(
            tempCtx,
            0,
            0,
            singleW,
            singleH,
            a5W,
            a5H,
            setupQrImage
          );
          setComputedScaleDenom(usedScale);

          if (orientation === 'PORTRAIT') {
            // Berdampingan Kiri & Kanan pada A4 Landscape
            ctx.drawImage(tempCanvas, 0, 0);
            ctx.drawImage(tempCanvas, sheetW - singleW, 0);

            // Garis potong tengah vertikal
            ctx.save();
            ctx.setLineDash([10, 8]);
            ctx.strokeStyle = '#64748b';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(sheetW / 2, 0);
            ctx.lineTo(sheetW / 2, sheetH);
            ctx.stroke();
            ctx.restore();
          } else {
            // Bertumpuk Atas & Bawah pada A4 Portrait
            ctx.drawImage(tempCanvas, 0, 0);
            ctx.drawImage(tempCanvas, 0, sheetH - singleH);

            // Garis potong tengah horizontal
            ctx.save();
            ctx.setLineDash([10, 8]);
            ctx.strokeStyle = '#64748b';
            ctx.lineWidth = 2;
            ctx.beginPath();
            ctx.moveTo(0, sheetH / 2);
            ctx.lineTo(sheetW, sheetH / 2);
            ctx.stroke();
            ctx.restore();
          }
        }
      } else {
        const baseSpec = PAPER_DIMENSIONS_MM[paperSize];
        const physW =
          orientation === 'PORTRAIT' ? baseSpec.widthMm : baseSpec.heightMm;
        const physH =
          orientation === 'PORTRAIT' ? baseSpec.heightMm : baseSpec.widthMm;

        const canvasW = Math.round(physW * pxPerMm);
        const canvasH = Math.round(physH * pxPerMm);
        canvas.width = canvasW;
        canvas.height = canvasH;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        const usedScale = await renderSingleMapPageOnContext(
          ctx,
          0,
          0,
          canvasW,
          canvasH,
          physW,
          physH,
          setupQrImage
        );
        setComputedScaleDenom(usedScale);
      }

      setPreviewDataUrl(canvas.toDataURL('image/png'));
    } finally {
      setIsRendering(false);
    }
  }, [
    paperSize,
    orientation,
    showSetupQrOnMap,
    course.setupQrCode,
    renderSingleMapPageOnContext,
  ]);

  useEffect(() => {
    void generatePrintableMapCanvas();
  }, [generatePrintableMapCanvas]);

  const handleDownloadPng = () => {
    if (!previewDataUrl) return;
    const safeCourse = (customTitle || course.name || 'peta-orienteering')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const link = document.createElement('a');
    link.download = `peta-${safeCourse}-${paperSize.toLowerCase()}-1-${computedScaleDenom}.png`;
    link.href = previewDataUrl;
    link.click();
  };

  const handleDownloadPdf = () => {
    const canvas = canvasRef.current;
    if (!canvas || !previewDataUrl) return;

    let sheetWidthMm = 210;
    let sheetHeightMm = 297;
    if (paperSize === 'A5_2UP_A4') {
      sheetWidthMm =
        orientation === 'PORTRAIT'
          ? PAPER_DIMENSIONS_MM.A4.heightMm
          : PAPER_DIMENSIONS_MM.A4.widthMm;
      sheetHeightMm =
        orientation === 'PORTRAIT'
          ? PAPER_DIMENSIONS_MM.A4.widthMm
          : PAPER_DIMENSIONS_MM.A4.heightMm;
    } else {
      const baseSpec = PAPER_DIMENSIONS_MM[paperSize];
      sheetWidthMm =
        orientation === 'PORTRAIT' ? baseSpec.widthMm : baseSpec.heightMm;
      sheetHeightMm =
        orientation === 'PORTRAIT' ? baseSpec.heightMm : baseSpec.widthMm;
    }

    const pdfBlob = buildPdfFromCanvasWithMm(canvas, sheetWidthMm, sheetHeightMm);
    const pdfUrl = URL.createObjectURL(pdfBlob);
    const safeCourse = (customTitle || course.name || 'peta-orienteering')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/(^-|-$)/g, '');
    const link = document.createElement('a');
    link.download = `peta-${safeCourse}-${paperSize.toLowerCase()}-1-${computedScaleDenom}.pdf`;
    link.href = pdfUrl;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    window.setTimeout(() => URL.revokeObjectURL(pdfUrl), 4000);
  };

  const handlePrintSheet = () => {
    try {
      window.print();
    } catch {
      handleDownloadPdf();
    }
  };

  // Hitung aturan @page CSS untuk ukuran kertas cetak
  const printCssPageRule = useMemo(() => {
    if (paperSize === 'A5_2UP_A4') {
      const a4Orient = orientation === 'PORTRAIT' ? 'landscape' : 'portrait';
      return `@page { size: A4 ${a4Orient}; margin: 0mm; }`;
    }
    const cssOrient = orientation === 'PORTRAIT' ? 'portrait' : 'landscape';
    return `@page { size: ${paperSize} ${cssOrient}; margin: 0mm; }`;
  }, [paperSize, orientation]);

  return (
    <div className="fixed inset-0 z-50 bg-black/85 backdrop-blur-sm flex items-center justify-center p-3 sm:p-5 overflow-y-auto">
      <style>{`
        @media print {
          ${printCssPageRule}
          body * {
            visibility: hidden !important;
          }
          #orientra-printable-map-sheet,
          #orientra-printable-map-sheet * {
            visibility: visible !important;
          }
          #orientra-printable-map-sheet {
            position: fixed !important;
            inset: 0 !important;
            width: 100vw !important;
            height: 100vh !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            display: flex !important;
            align-items: center !important;
            justify-content: center !important;
            z-index: 99999 !important;
          }
          #orientra-printable-map-sheet img {
            width: 100% !important;
            height: 100% !important;
            object-fit: contain !important;
          }
        }
      `}</style>

      {/* Canvas tersembunyi tempat merender peta beresolusi cetak */}
      <canvas ref={canvasRef} className="hidden" />

      {/* Elemen khusus saat tombol Print ditekan */}
      {previewDataUrl && (
        <div id="orientra-printable-map-sheet" className="hidden print:flex">
          <img src={previewDataUrl} alt="Peta Cetak Orienteering" />
        </div>
      )}

      <div className="bg-slate-900 border border-slate-700 rounded-2xl max-w-6xl w-full max-h-[93vh] flex flex-col shadow-2xl overflow-hidden print:hidden">
        {/* Header Modal */}
        <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-3.5 border-b border-slate-800 bg-slate-950/80">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-xl bg-fuchsia-500/15 text-fuchsia-300 border border-fuchsia-500/30">
              <Compass className="w-5 h-5" />
            </div>
            <div>
              <div className="text-[11px] font-mono uppercase tracking-wider text-fuchsia-300 font-bold">
                Cetak &amp; Download Peta Orienteering (Standar IOF)
              </div>
              <h2 className="text-base font-extrabold text-white">
                {course.name} ({sortedCheckpoints.length} Pos CP •{' '}
                {formatScaleNumber(computedScaleDenom)})
              </h2>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={isRendering || !previewDataUrl}
              onClick={handleDownloadPdf}
              className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 shadow-lg shadow-amber-500/20 transition cursor-pointer disabled:opacity-50"
              title="Unduh langsung file PDF sesuai ukuran kertas (A5/A4/A3)"
            >
              <FileText className="w-4 h-4" />
              <span>Download PDF Siap Cetak</span>
            </button>

            <button
              type="button"
              disabled={isRendering || !previewDataUrl}
              onClick={handleDownloadPng}
              className="px-3.5 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 shadow-lg shadow-emerald-500/20 transition cursor-pointer disabled:opacity-50"
              title="Unduh gambar PNG resolusi tinggi"
            >
              <Download className="w-4 h-4" />
              <span>Download .PNG HD</span>
            </button>

            <button
              type="button"
              disabled={isRendering || !previewDataUrl}
              onClick={handlePrintSheet}
              className="px-3 py-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-bold text-xs flex items-center gap-1.5 border border-slate-700 transition cursor-pointer disabled:opacity-50"
              title="Buka dialog printer browser (jika tidak berjalan di dalam iframe)"
            >
              <Printer className="w-4 h-4" />
              <span>Print</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="p-2 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition cursor-pointer"
              title="Tutup"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body: Kiri Pengaturan Cetak, Kanan Pratinjau Lembar Peta */}
        <div className="grid grid-cols-1 lg:grid-cols-12 flex-1 overflow-y-auto divide-y lg:divide-y-0 lg:divide-x divide-slate-800">
          {/* Panel Pengaturan Peta Cetak */}
          <div className="lg:col-span-4 p-4 space-y-3.5 text-xs bg-slate-950/50 overflow-y-auto">
            <div>
              <label className="block text-slate-300 font-semibold mb-1">
                Judul / Nama Peta di Kertas Cetak
              </label>
              <input
                type="text"
                value={customTitle}
                onChange={(e) => setCustomTitle(e.target.value)}
                placeholder="Masukkan nama peta..."
                className="w-full px-3 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white focus:border-fuchsia-400 outline-none"
              />
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Ukuran Kertas
                </label>
                <select
                  value={paperSize}
                  onChange={(e) => setPaperSize(e.target.value as MapPaperSize)}
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white focus:border-fuchsia-400 outline-none"
                >
                  <option value="A4">A4 (210 × 297 mm)</option>
                  <option value="A3">A3 Besar (297 × 420 mm)</option>
                  <option value="A5">A5 Satuan (148 × 210 mm)</option>
                  <option value="A5_2UP_A4">
                    2 Peta A5 di 1 Kertas A4 (Hemat)
                  </option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Orientasi Peta
                </label>
                <select
                  value={orientation}
                  onChange={(e) =>
                    setOrientation(e.target.value as MapPaperOrientation)
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white focus:border-fuchsia-400 outline-none"
                >
                  <option value="PORTRAIT">Portrait (Tegak)</option>
                  <option value="LANDSCAPE">Landscape (Mendatar)</option>
                </select>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5">
              <div>
                <label className="block text-slate-300 font-semibold mb-1">
                  Skala Peta Orienteering
                </label>
                <select
                  value={scalePreset}
                  onChange={(e) => {
                    const nextVal = e.target.value as MapScalePreset;
                    if (nextVal === 'CUSTOM' && scalePreset !== 'CUSTOM') {
                      setCustomScaleInput(String(computedScaleDenom || 3000));
                    }
                    setScalePreset(nextVal);
                  }}
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white font-mono focus:border-fuchsia-400 outline-none"
                >
                  <option value="AUTO">
                    Otomatis Fit ({formatScaleNumber(computedScaleDenom)})
                  </option>
                  <option value="2500">1 : 2.500 (Sprint)</option>
                  <option value="4000">1 : 4.000 (Sprint)</option>
                  <option value="5000">1 : 5.000 (Standar)</option>
                  <option value="7500">1 : 7.500 (Middle)</option>
                  <option value="10000">1 : 10.000 (Standar IOF)</option>
                  <option value="15000">1 : 15.000 (Long)</option>
                  <option value="CUSTOM">Custom Skala (Isi Sendiri)</option>
                </select>
              </div>

              <div>
                <label className="block text-slate-300 font-semibold mb-1 flex items-center gap-1">
                  <Layers className="w-3.5 h-3.5 text-amber-400" />
                  <span>Dasar Peta</span>
                </label>
                <select
                  value={tileStyle}
                  onChange={(e) =>
                    setTileStyle(e.target.value as MapPrintTileStyle)
                  }
                  className="w-full px-2.5 py-2 rounded-lg bg-slate-900 border border-slate-700 text-white focus:border-fuchsia-400 outline-none"
                >
                  <option value="ISSOM_PSEUDO">
                    ISSOM / PseudO (Standar IOF + Kontur 5m)
                  </option>
                  <option value="ISSOM_STREETO">
                    ISSOM Street-O (Hitam-Putih + Kontur 5m)
                  </option>
                  <option value="STREET">Peta Jalan (OSM)</option>
                  <option value="TOPO">Topografi (Kontur)</option>
                  <option value="SATELLITE">Citra Satelit</option>
                </select>
              </div>
            </div>

            {scalePreset === 'CUSTOM' && (
              <div className="p-2.5 rounded-xl bg-fuchsia-500/10 border border-fuchsia-500/30 space-y-1.5">
                <label className="block text-fuchsia-200 font-semibold text-xs">
                  Masukkan Angka Skala Custom (500 – 100.000)
                </label>
                <div className="flex items-center gap-2">
                  <span className="px-2.5 py-1.5 rounded-lg bg-slate-900 border border-slate-700 text-fuchsia-300 font-mono font-bold">
                    1 :
                  </span>
                  <input
                    type="number"
                    min={500}
                    max={100000}
                    step={100}
                    value={customScaleInput}
                    onChange={(e) => setCustomScaleInput(e.target.value)}
                    placeholder="Contoh: 3000"
                    className="flex-1 px-3 py-1.5 rounded-lg bg-slate-900 border border-fuchsia-500/40 text-white font-mono font-bold focus:border-fuchsia-400 outline-none"
                  />
                </div>
              </div>
            )}

            <div className="p-3 rounded-xl bg-slate-900/90 border border-slate-800 space-y-2">
              <div className="font-bold text-slate-200 text-xs">
                Kelengkapan Elemen Peta Orienteering
              </div>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showRouteLines}
                  onChange={(e) => setShowRouteLines(e.target.checked)}
                  className="rounded border-slate-700 accent-fuchsia-500"
                />
                <span>Garis Penghubung Rute Antar-Pos (Magenta IOF)</span>
              </label>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showCpCodeNextToOrder}
                  onChange={(e) => setShowCpCodeNextToOrder(e.target.checked)}
                  className="rounded border-slate-700 accent-fuchsia-500"
                />
                <span>Tampilkan Kode Pos di Samping Nomor Urut (1 (CP1))</span>
              </label>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showNorthLines}
                  onChange={(e) => setShowNorthLines(e.target.checked)}
                  className="rounded border-slate-700 accent-fuchsia-500"
                />
                <span>Garis Utara Magnetik (Magnetic North Lines) &amp; Kompas</span>
              </label>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showControlDescriptions}
                  onChange={(e) =>
                    setShowControlDescriptions(e.target.checked)
                  }
                  className="rounded border-slate-700 accent-fuchsia-500"
                />
                <span>Tabel Deskripsi Pos (Control Description Sheet)</span>
              </label>

              <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                <input
                  type="checkbox"
                  checked={showSetupQrOnMap}
                  onChange={(e) => setShowSetupQrOnMap(e.target.checked)}
                  className="rounded border-slate-700 accent-fuchsia-500"
                />
                <span>Sertakan Setup QR Code di Pojok Kertas Peta</span>
              </label>
            </div>

            {paperSize === 'A5_2UP_A4' && (
              <div className="p-2.5 rounded-xl bg-amber-500/10 border border-amber-500/30 text-amber-200 text-[11px] leading-relaxed">
                ✂️ <strong>Mode Hemat 2-in-1 (A5 di Kertas A4):</strong> Mencetak 2 peta ukuran A5 berdampingan dalam 1 lembar kertas A4 lengkap dengan garis potong tengah. Skala milimeter tetap 100% akurat ukuran A5.
              </div>
            )}

            <button
              type="button"
              disabled={isRendering}
              onClick={() => void generatePrintableMapCanvas()}
              className="w-full py-2 px-3 rounded-xl bg-slate-800 hover:bg-slate-700 text-slate-200 font-semibold text-xs flex items-center justify-center gap-1.5 border border-slate-700 transition cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isRendering ? 'animate-spin text-amber-400' : ''}`}
              />
              <span>
                {isRendering ? 'Merender Peta...' : 'Segarkan Pratinjau Peta'}
              </span>
            </button>
          </div>

          {/* Panel Pratinjau Lembar Peta Cetak */}
          <div className="lg:col-span-8 p-4 bg-slate-950 flex flex-col items-center justify-center min-h-[420px] relative">
            {isRendering && (
              <div className="absolute inset-0 bg-slate-950/75 backdrop-blur-[2px] z-10 flex flex-col items-center justify-center gap-2 text-xs text-fuchsia-200 font-semibold">
                <RefreshCw className="w-6 h-6 animate-spin text-fuchsia-400" />
                <span>Menyusun tile peta &amp; simbol orienteering IOF...</span>
              </div>
            )}

            {previewDataUrl ? (
              <div className="w-full flex flex-col items-center gap-2">
                <div className="max-h-[72vh] overflow-auto rounded-xl border border-slate-800 bg-slate-900 p-2 shadow-2xl flex items-center justify-center">
                  <img
                    src={previewDataUrl}
                    alt="Pratinjau Peta Cetak Orienteering"
                    className="max-h-[68vh] w-auto object-contain rounded shadow-lg bg-white"
                  />
                </div>
                <div className="text-[11px] text-slate-400 font-mono flex flex-wrap items-center justify-center gap-3">
                  <span>
                    Kertas:{' '}
                    <strong className="text-white">
                      {paperSize === 'A5_2UP_A4'
                        ? '2× A5 dalam 1 Lembar A4'
                        : PAPER_DIMENSIONS_MM[paperSize].label}
                    </strong>
                  </span>
                  <span>•</span>
                  <span>
                    Skala Presisi:{' '}
                    <strong className="text-amber-300">
                      {formatScaleNumber(computedScaleDenom)}
                    </strong>
                  </span>
                </div>
              </div>
            ) : (
              <div className="text-center text-slate-400 text-xs flex flex-col items-center gap-2">
                <MapIcon className="w-8 h-8 text-slate-600" />
                <span>Menyiapkan pratinjau peta cetak...</span>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
