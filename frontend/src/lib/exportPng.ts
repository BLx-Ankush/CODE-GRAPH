// PNG export of the current graph scope. The graph is rasterized with
// html-to-image (as in React Flow's download-image example), then composed
// onto a canvas with a header (project, revision, scope, view), a health
// legend and the selected diagnostic, so the image stands on its own.
import { toPng } from 'html-to-image';
import { getNodesBounds, getViewportForBounds, type Node } from '@xyflow/react';

export interface ExportMeta {
  project: string;
  revision: string;
  scope: string;
  view: 'Current' | 'Proposed' | 'Candidate';
  viewNote: string;
  dataSource: string;
  selectedDiagnostic: string | null;
  fileName: string;
}

const LEGEND: { text: string; fill: string; stroke: string; dash?: boolean }[] = [
  { text: '? Detected here', fill: '#231a1e', stroke: '#e15c65' },
  { text: '? Potentially affected', fill: '#0c0e12', stroke: '#e5b567', dash: true },
  { text: 'Checks passed', fill: '#142019', stroke: '#4ade80' },
  { text: 'Unchecked', fill: '#13161b', stroke: '#3d424b' },
  { text: 'Proposed new', fill: '#142019', stroke: '#4ade80', dash: true },
  { text: 'Modified', fill: '#1c1a28', stroke: '#a396db' },
];

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function wrap(ctx: CanvasRenderingContext2D, text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/);
  const lines: string[] = [];
  let line = '';
  for (const w of words) {
    const next = line ? `${line} ${w}` : w;
    if (ctx.measureText(next).width > maxWidth && line) {
      lines.push(line);
      line = w;
    } else line = next;
  }
  if (line) lines.push(line);
  return lines;
}

export async function exportGraphPng(viewportEl: HTMLElement, nodes: Node[], meta: ExportMeta): Promise<{ dataUrl: string; width: number; height: number }> {
  const bounds = getNodesBounds(nodes);
  const graphW = Math.round(Math.min(Math.max(bounds.width * 1.25 + 120, 1200), 2800));
  const graphH = Math.round(Math.min(Math.max(bounds.height * 1.25 + 120, 560), 1800));
  const vp = getViewportForBounds(bounds, graphW, graphH, 0.4, 1.6, 0.08);
  const graphUrl = await toPng(viewportEl, {
    backgroundColor: '#09090b',
    width: graphW,
    height: graphH,
    pixelRatio: 1,
    // The travelling pulse on traced edges is motion, not data: keep it out of the image.
    filter: (n: HTMLElement) => !n.classList?.contains('cg-edge-pulse'),
    style: { width: `${graphW}px`, height: `${graphH}px`, transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` },
  });
  const graph = await loadImage(graphUrl);

  const scale = 2;
  const pad = 32;
  const headerH = 104;
  const width = graphW + pad * 2;
  const measure = document.createElement('canvas').getContext('2d')!;
  measure.font = '15px system-ui, sans-serif';
  const diagLines = meta.selectedDiagnostic ? wrap(measure, meta.selectedDiagnostic, width - pad * 2 - 150) : [];
  const footerH = 88 + diagLines.length * 22;
  const height = headerH + graphH + footerH;

  const canvas = document.createElement('canvas');
  canvas.width = width * scale;
  canvas.height = height * scale;
  const ctx = canvas.getContext('2d')!;
  ctx.scale(scale, scale);
  ctx.fillStyle = '#0c0e12';
  ctx.fillRect(0, 0, width, height);

  ctx.fillStyle = '#e4e8ef';
  ctx.font = '600 24px system-ui, sans-serif';
  ctx.fillText(`${meta.project} · ${meta.scope}`, pad, 42);
  ctx.font = '15px system-ui, sans-serif';
  ctx.fillStyle = '#9299a5';
  ctx.fillText(`Revision ${meta.revision} · ${meta.dataSource} · exported ${new Date().toLocaleString()}`, pad, 70);
  const badge = `${meta.view} view`;
  ctx.font = '600 15px system-ui, sans-serif';
  const bw = ctx.measureText(badge).width + 24;
  const bx = width - pad - bw;
  ctx.fillStyle = meta.view === 'Current' ? '#191d24' : '#1c1a28';
  ctx.strokeStyle = meta.view === 'Current' ? '#83a6d3' : '#a396db';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.roundRect(bx, 24, bw, 30, 6);
  ctx.fill();
  ctx.stroke();
  ctx.fillStyle = meta.view === 'Current' ? '#b4c8e3' : '#c9c1ee';
  ctx.fillText(badge, bx + 12, 44);
  ctx.font = '13px system-ui, sans-serif';
  ctx.fillStyle = '#9299a5';
  const note = meta.viewNote;
  ctx.fillText(note, width - pad - ctx.measureText(note).width, 76);
  ctx.strokeStyle = '#30343c';
  ctx.beginPath();
  ctx.moveTo(pad, headerH - 12);
  ctx.lineTo(width - pad, headerH - 12);
  ctx.stroke();

  ctx.drawImage(graph, pad, headerH, graphW, graphH);

  let y = headerH + graphH + 28;
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillStyle = '#e4e8ef';
  ctx.fillText('Legend', pad, y);
  let x = pad + 64;
  ctx.font = '13px system-ui, sans-serif';
  for (const item of LEGEND) {
    ctx.fillStyle = item.fill;
    ctx.strokeStyle = item.stroke;
    ctx.lineWidth = 2;
    ctx.setLineDash(item.dash ? [4, 3] : []);
    ctx.beginPath();
    ctx.roundRect(x, y - 12, 22, 16, 4);
    ctx.fill();
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = '#c8ced8';
    ctx.fillText(item.text, x + 30, y);
    x += 30 + ctx.measureText(item.text).width + 26;
  }
  y += 24;
  ctx.fillStyle = '#9299a5';
  ctx.fillText('Arrows point from caller or importer to its dependency. Markers come from backend diagnostics and checks.', pad + 64, y);
  if (diagLines.length) {
    y += 30;
    ctx.font = '600 15px system-ui, sans-serif';
    ctx.fillStyle = '#ef9da2';
    ctx.fillText('Selected issue', pad, y);
    ctx.font = '15px system-ui, sans-serif';
    ctx.fillStyle = '#e4e8ef';
    diagLines.forEach((line, i) => ctx.fillText(line, pad + 130, y + i * 22));
  }
  return { dataUrl: canvas.toDataURL('image/png'), width: width * scale, height: height * scale };
}

export function downloadDataUrl(dataUrl: string, fileName: string) {
  const a = document.createElement('a');
  a.href = dataUrl;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  a.remove();
}
