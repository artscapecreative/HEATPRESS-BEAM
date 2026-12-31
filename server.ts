import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import zlib from 'node:zlib';
import dotenv from 'dotenv';
import express from 'express';
import type { Request, Response } from 'express';
import {
  INITIAL_ARTWORKS,
  INITIAL_JOB_MAPPINGS,
  createInitialCalibration,
  createInitialPressState,
  resolvePlaten,
} from './src/shared/catalog.ts';
import type {
  ArtworkItem,
  JobFileEntry,
  JobMapping,
  PresenceSnapshot,
  PressId,
  PressState,
  ProjectorCalibration,
  StudioState,
} from './src/types.ts';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT) || 3000;
const IS_PROD = process.env.NODE_ENV === 'production';

// Persistent storage directories (kept strictly inside project workspace)
const DATA_DIR = path.resolve(__dirname, 'data');
const UPLOADS_DIR = path.resolve(DATA_DIR, 'uploads');
const STATE_FILE = path.resolve(DATA_DIR, 'studio-state.json');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });

// Fixed official YoPrint endpoints (no user-supplied outbound target URLs)
const YOPRINT_API_ORIGIN = 'https://secure.yoprint.com';
const YOPRINT_MCP_URL =
  process.env.YOPRINT_MCP_URL === 'https://mcp.yoprint.com/mcp'
    ? process.env.YOPRINT_MCP_URL
    : 'https://mcp.yoprint.com/mcp';

const ALLOWED_IMAGE_MIME_EXT: Record<string, string> = {
  'image/png': '.png',
  'image/jpeg': '.jpg',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'image/svg+xml': '.svg',
};

const MAX_UPLOAD_BYTES = 12 * 1024 * 1024; // 12 MB

interface PersistedState {
  presses: Record<PressId, PressState>;
  calibrations: Record<PressId, ProjectorCalibration>;
  artworks: ArtworkItem[];
  mappings: JobMapping[];
  linkedMode: boolean;
}

function createDefaultPersistedState(): PersistedState {
  return {
    presses: {
      A: createInitialPressState('A'),
      B: createInitialPressState('B'),
    },
    calibrations: {
      A: createInitialCalibration('A'),
      B: createInitialCalibration('B'),
    },
    artworks: [...INITIAL_ARTWORKS],
    mappings: [...INITIAL_JOB_MAPPINGS],
    linkedMode: false,
  };
}

function loadState(): PersistedState {
  try {
    if (fs.existsSync(STATE_FILE)) {
      const raw = fs.readFileSync(STATE_FILE, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedState>;
      const fallback = createDefaultPersistedState();
      return {
        presses: {
          A: parsed.presses?.A ?? fallback.presses.A,
          B: parsed.presses?.B ?? fallback.presses.B,
        },
        calibrations: {
          A: parsed.calibrations?.A ?? fallback.calibrations.A,
          B: parsed.calibrations?.B ?? fallback.calibrations.B,
        },
        artworks: Array.isArray(parsed.artworks) ? parsed.artworks : fallback.artworks,
        mappings: Array.isArray(parsed.mappings) ? parsed.mappings : fallback.mappings,
        linkedMode: Boolean(parsed.linkedMode),
      };
    }
  } catch (err) {
    console.warn('Could not load saved state, initializing defaults:', err instanceof Error ? err.message : err);
  }
  return createDefaultPersistedState();
}

let state: PersistedState = loadState();
let persistTimer: ReturnType<typeof setTimeout> | null = null;

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    try {
      const tmp = `${STATE_FILE}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8');
      fs.renameSync(tmp, STATE_FILE);
    } catch (err) {
      console.error('Failed to persist studio state:', err instanceof Error ? err.message : err);
    }
  }, 150);
}

// SSE client registry for real-time dual-press & iPad synchronization
type ClientRole = 'controller' | 'pressA' | 'pressB';

interface SseClient {
  id: string;
  role: ClientRole;
  res: Response;
}

const sseClients = new Map<string, SseClient>();

function getPresence(): PresenceSnapshot {
  let controllers = 0;
  let pressA = 0;
  let pressB = 0;
  for (const client of sseClients.values()) {
    if (client.role === 'pressA') pressA += 1;
    else if (client.role === 'pressB') pressB += 1;
    else controllers += 1;
  }
  return { controllers, pressA, pressB, total: sseClients.size };
}

function getFullSnapshot(): StudioState {
  return {
    ...state,
    presence: getPresence(),
    serverTime: new Date().toISOString(),
  };
}

function broadcast(eventName: string, data: unknown): void {
  const payload = `event: ${eventName}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const [id, client] of sseClients.entries()) {
    try {
      client.res.write(payload);
    } catch {
      sseClients.delete(id);
    }
  }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, Math.min(max, num));
}

function isValidPressId(value: string): value is PressId {
  return value === 'A' || value === 'B';
}

function isSafeImageUrl(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false;
  const trimmed = raw.trim();
  if (trimmed.startsWith('/src/assets/images/') || trimmed.startsWith('/api/uploads/') || trimmed.startsWith('/api/yoprint/file-proxy?')) {
    return true;
  }
  if (trimmed.startsWith('data:image/')) {
    return /^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,/i.test(trimmed);
  }
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}

function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower === '::1' || lower === '[::1]') {
    return true;
  }
  if (net.isIPv4(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts[0] === 127 || parts[0] === 10 || parts[0] === 0) return true;
    if (parts[0] === 169 && parts[1] === 254) return true;
    if (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) return true;
    if (parts[0] === 192 && parts[1] === 168) return true;
  }
  if (net.isIPv6(lower)) {
    if (lower.startsWith('fe80:') || lower.startsWith('fc') || lower.startsWith('fd') || lower === '::') {
      return true;
    }
  }
  return false;
}

function isAllowedYoPrintAssetHost(hostname: string): boolean {
  if (isPrivateOrLoopbackHost(hostname)) return false;
  const lower = hostname.toLowerCase();
  const extraHost = (process.env.YOPRINT_ASSET_HOST || '').trim().toLowerCase();
  if (extraHost && lower === extraHost) return true;
  return (
    lower === 'yoprint.com' ||
    lower.endsWith('.yoprint.com') ||
    lower.endsWith('.amazonaws.com') ||
    lower.endsWith('.cloudfront.net')
  );
}

function getYoPrintAuthConfig() {
  const apiKey = (process.env.YOPRINT_API_KEY || '').trim();
  const teamSlug = (process.env.YOPRINT_TEAM_SLUG || '').trim();
  const mcpToken = (process.env.YOPRINT_MCP_TOKEN || '').trim();
  return {
    apiKey,
    teamSlug,
    mcpToken,
    restConfigured: Boolean(apiKey && teamSlug),
    mcpTokenConfigured: Boolean(mcpToken),
  };
}

// Helper: parse YoPrint JSON payload (REST or MCP) into JobMapping file entries
function extractFilesFromYoPrintObject(obj: Record<string, unknown>, baseOrderKey: string): JobFileEntry[] {
  const files: JobFileEntry[] = [];
  const collect = (arr: unknown, defaultType: 'production_file' | 'mockup') => {
    if (!Array.isArray(arr)) return;
    for (const item of arr) {
      if (!item || typeof item !== 'object') continue;
      const rec = item as Record<string, unknown>;
      const rawUrl = String(rec.download_url || rec.url || rec.file_url || rec.preview_url || '').trim();
      if (!rawUrl || !rawUrl.startsWith('https://')) continue;
      let hostAllowed = false;
      try {
        hostAllowed = isAllowedYoPrintAssetHost(new URL(rawUrl).hostname);
      } catch {
        hostAllowed = false;
      }
      if (!hostAllowed) continue;
      const name = String(rec.name || rec.filename || rec.file_name || `${baseOrderKey}_file.png`).slice(0, 120);
      const lowerName = name.toLowerCase();
      let presetId = 'full_front';
      let widthIn = 11;
      if (lowerName.includes('left') && lowerName.includes('chest') || lowerName.includes('lc')) {
        presetId = 'left_chest';
        widthIn = 3.75;
      } else if (lowerName.includes('right') && lowerName.includes('chest') || lowerName.includes('rc')) {
        presetId = 'right_chest';
        widthIn = 3.75;
      } else if (lowerName.includes('back')) {
        presetId = 'full_back';
        widthIn = 12;
      } else if (lowerName.includes('sleeve')) {
        presetId = 'sleeve';
        widthIn = 3.5;
      }
      const isMockup = String(rec.type || rec.file_type || '').toLowerCase().includes('mockup') || defaultType === 'mockup';
      files.push({
        id: String(rec.id || rec.hash_id || crypto.randomUUID()),
        name,
        type: isMockup ? 'mockup' : 'production_file',
        url: `/api/yoprint/file-proxy?url=${encodeURIComponent(rawUrl)}`,
        aspectRatio: clamp(rec.aspect_ratio, 0.2, 5, 1),
        presetId,
        widthIn,
        notes: isMockup ? 'Mockup proof from YoPrint' : 'Production file from YoPrint',
      });
    }
  };

  collect(obj.production_files, 'production_file');
  collect(obj.files, 'production_file');
  collect(obj.mockups, 'mockup');
  collect(obj.mockup_files, 'mockup');

  if (Array.isArray(obj.jobs)) {
    for (const j of obj.jobs) {
      if (j && typeof j === 'object') {
        files.push(...extractFilesFromYoPrintObject(j as Record<string, unknown>, baseOrderKey));
      }
    }
  }
  return files;
}

async function callYoPrintMcp(method: string, params: Record<string, unknown>, token?: string) {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  const resp = await fetch(YOPRINT_MCP_URL, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: crypto.randomUUID(),
      method,
      params,
    }),
    signal: AbortSignal.timeout(10000),
  });
  const text = await resp.text();
  let parsed: Record<string, unknown> | null = null;
  if (text.trim().startsWith('{')) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      parsed = null;
    }
  } else {
    // Handle text/event-stream response lines ("data: {...}")
    const dataLine = text
      .split(/\r?\n/)
      .find((line) => line.startsWith('data:'));
    if (dataLine) {
      try {
        parsed = JSON.parse(dataLine.slice(5).trim()) as Record<string, unknown>;
      } catch {
        parsed = null;
      }
    }
  }
  return {
    ok: resp.ok,
    status: resp.status,
    authChallenge: resp.headers.get('www-authenticate'),
    body: parsed,
    raw: text.slice(0, 600),
  };
}

function sanitizePressPatch(current: PressState, patch: Record<string, unknown>): PressState {
  const next: PressState = {
    ...current,
    placement: { ...current.placement },
    display: { ...current.display },
    updatedAt: new Date().toISOString(),
  };

  if (typeof patch.label === 'string' && patch.label.trim()) {
    next.label = patch.label.trim().slice(0, 48);
  }
  if (typeof patch.platenId === 'string') {
    next.platenId = patch.platenId.slice(0, 32);
  }
  if (patch.customPlatenW !== undefined) {
    next.customPlatenW = clamp(patch.customPlatenW, 3, 36, current.customPlatenW);
  }
  if (patch.customPlatenH !== undefined) {
    next.customPlatenH = clamp(patch.customPlatenH, 3, 36, current.customPlatenH);
  }
  if (patch.activeJobCode === null || typeof patch.activeJobCode === 'string') {
    next.activeJobCode = patch.activeJobCode ? patch.activeJobCode.slice(0, 80) : null;
  }
  if (patch.activeJobTitle === null || typeof patch.activeJobTitle === 'string') {
    next.activeJobTitle = patch.activeJobTitle ? patch.activeJobTitle.slice(0, 100) : null;
  }

  if (patch.placement && typeof patch.placement === 'object') {
    const p = patch.placement as Record<string, unknown>;
    const platen = resolvePlaten(next.platenId, next.customPlatenW, next.customPlatenH);
    if (p.artworkId === null || typeof p.artworkId === 'string') {
      next.placement.artworkId = p.artworkId ? p.artworkId.slice(0, 120) : null;
    }
    if (typeof p.artworkName === 'string') {
      next.placement.artworkName = p.artworkName.slice(0, 120);
    }
    if (p.artworkUrl === null) {
      next.placement.artworkUrl = null;
    } else if (isSafeImageUrl(p.artworkUrl)) {
      next.placement.artworkUrl = p.artworkUrl;
    }
    if (p.widthIn !== undefined) {
      next.placement.widthIn = clamp(p.widthIn, 0.5, 40, current.placement.widthIn);
    }
    if (p.heightIn !== undefined) {
      next.placement.heightIn = clamp(p.heightIn, 0.5, 40, current.placement.heightIn);
    }
    if (p.xIn !== undefined) {
      next.placement.xIn = clamp(p.xIn, -platen.widthIn, platen.widthIn, current.placement.xIn);
    }
    if (p.yFromTopIn !== undefined) {
      next.placement.yFromTopIn = clamp(p.yFromTopIn, -10, platen.heightIn + 5, current.placement.yFromTopIn);
    }
    if (p.rotationDeg !== undefined) {
      next.placement.rotationDeg = clamp(p.rotationDeg, -180, 180, current.placement.rotationDeg);
    }
    if (typeof p.flipH === 'boolean') next.placement.flipH = p.flipH;
    if (typeof p.flipV === 'boolean') next.placement.flipV = p.flipV;
    if (p.opacity !== undefined) next.placement.opacity = clamp(p.opacity, 0.1, 1, current.placement.opacity);
    if (p.brightness !== undefined) next.placement.brightness = clamp(p.brightness, 0.4, 2.2, current.placement.brightness);
    if (p.contrast !== undefined) next.placement.contrast = clamp(p.contrast, 0.5, 2.5, current.placement.contrast);
    if (p.blendMode === 'screen' || p.blendMode === 'normal' || p.blendMode === 'outline') {
      next.placement.blendMode = p.blendMode;
    }
    if (typeof p.presetId === 'string') next.placement.presetId = p.presetId.slice(0, 40);
    if (typeof p.locked === 'boolean') next.placement.locked = p.locked;
  }

  if (patch.display && typeof patch.display === 'object') {
    const d = patch.display as Record<string, unknown>;
    if (typeof d.showGrid === 'boolean') next.display.showGrid = d.showGrid;
    if (typeof d.showHalfInchGrid === 'boolean') next.display.showHalfInchGrid = d.showHalfInchGrid;
    if (typeof d.showCenterCrosshair === 'boolean') next.display.showCenterCrosshair = d.showCenterCrosshair;
    if (typeof d.showCollarDropRuler === 'boolean') next.display.showCollarDropRuler = d.showCollarDropRuler;
    if (typeof d.showGarmentOutline === 'boolean') next.display.showGarmentOutline = d.showGarmentOutline;
    if (typeof d.showPlatenBorder === 'boolean') next.display.showPlatenBorder = d.showPlatenBorder;
    if (typeof d.showDimensionsLabel === 'boolean') next.display.showDimensionsLabel = d.showDimensionsLabel;
    if (typeof d.blackout === 'boolean') next.display.blackout = d.blackout;
    if (d.gridOpacity !== undefined) next.display.gridOpacity = clamp(d.gridOpacity, 0.1, 1, current.display.gridOpacity);
    if (
      d.gridColor === '#f59e0b' ||
      d.gridColor === '#22d3ee' ||
      d.gridColor === '#ffffff' ||
      d.gridColor === '#4ade80' ||
      d.gridColor === '#f43f5e'
    ) {
      next.display.gridColor = d.gridColor;
    }
    if (
      d.garmentType === 'tee' ||
      d.garmentType === 'hoodie' ||
      d.garmentType === 'crewneck' ||
      d.garmentType === 'polo' ||
      d.garmentType === 'tote' ||
      d.garmentType === 'none'
    ) {
      next.display.garmentType = d.garmentType;
    }
  }

  return next;
}

function sanitizeCalibrationPatch(current: ProjectorCalibration, patch: Record<string, unknown>): ProjectorCalibration {
  const next: ProjectorCalibration = {
    ...current,
    corners: {
      tl: { ...current.corners.tl },
      tr: { ...current.corners.tr },
      br: { ...current.corners.br },
      bl: { ...current.corners.bl },
    },
    updatedAt: new Date().toISOString(),
  };

  if (patch.mountRotation === 0 || patch.mountRotation === 90 || patch.mountRotation === 180 || patch.mountRotation === 270) {
    next.mountRotation = patch.mountRotation;
  }
  if (typeof patch.flipH === 'boolean') next.flipH = patch.flipH;
  if (typeof patch.flipV === 'boolean') next.flipV = patch.flipV;
  if (patch.scalePct !== undefined) next.scalePct = clamp(patch.scalePct, 35, 140, current.scalePct);
  if (patch.offsetXpx !== undefined) next.offsetXpx = clamp(patch.offsetXpx, -600, 600, current.offsetXpx);
  if (patch.offsetYpx !== undefined) next.offsetYpx = clamp(patch.offsetYpx, -600, 600, current.offsetYpx);
  if (typeof patch.showTestPattern === 'boolean') next.showTestPattern = patch.showTestPattern;
  if (typeof patch.showStatusBadge === 'boolean') next.showStatusBadge = patch.showStatusBadge;

  if (patch.corners && typeof patch.corners === 'object') {
    const c = patch.corners as Record<string, { x?: unknown; y?: unknown }>;
    for (const key of ['tl', 'tr', 'br', 'bl'] as const) {
      if (c[key]) {
        next.corners[key] = {
          x: clamp(c[key].x, -25, 25, current.corners[key].x),
          y: clamp(c[key].y, -25, 25, current.corners[key].y),
        };
      }
    }
  }
  return next;
}

async function startServer(): Promise<void> {
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json({ limit: '18mb' }));

  // Baseline security headers
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  // Safe uploaded artwork serving (strict UUID/ext path confinement)
  app.get('/api/uploads/:filename', (req: Request, res: Response) => {
    const filename = path.basename(String(req.params.filename || ''));
    if (!/^[a-f0-9-]+\.(png|jpg|webp|gif|svg)$/i.test(filename)) {
      res.status(400).json({ error: 'Invalid filename' });
      return;
    }
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep) || !fs.existsSync(resolved)) {
      res.status(404).json({ error: 'Artwork file not found' });
      return;
    }
    if (filename.toLowerCase().endsWith('.svg')) {
      res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'");
    }
    res.sendFile(resolved);
  });

  // Real-time Server-Sent Events stream for controller + Press A/B projectors
  app.get('/api/events', (req: Request, res: Response) => {
    const roleParam = String(req.query.role || 'controller');
    const role: ClientRole =
      roleParam === 'pressA' || roleParam === 'pressB' ? roleParam : 'controller';
    const clientId = crypto.randomUUID();

    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    sseClients.set(clientId, { id: clientId, role, res });

    // Initial full snapshot
    res.write(`event: sync\ndata: ${JSON.stringify(getFullSnapshot())}\n\n`);
    broadcast('presence:updated', getPresence());

    const keepalive = setInterval(() => {
      try {
        res.write(': keepalive\n\n');
      } catch {
        clearInterval(keepalive);
      }
    }, 25000);

    req.on('close', () => {
      clearInterval(keepalive);
      sseClients.delete(clientId);
      broadcast('presence:updated', getPresence());
    });
  });

  // Authoritative state fetch
  app.get('/api/state', (_req: Request, res: Response) => {
    res.json(getFullSnapshot());
  });

  // Toggle linked dual-press mode
  app.put('/api/linked', (req: Request, res: Response) => {
    state.linkedMode = Boolean(req.body?.linkedMode);
    schedulePersist();
    broadcast('linked:updated', { linkedMode: state.linkedMode });
    res.json({ linkedMode: state.linkedMode });
  });

  // Update press state (single press or both if ?target=BOTH)
  app.put('/api/press/:pressId', (req: Request, res: Response) => {
    const rawId = String(req.params.pressId || '').toUpperCase();
    const patch = (req.body || {}) as Record<string, unknown>;
    const applyBoth = rawId === 'BOTH' || req.query.both === 'true';

    if (!applyBoth && !isValidPressId(rawId)) {
      res.status(400).json({ error: 'Invalid press ID. Use A, B, or BOTH.' });
      return;
    }

    const targets: PressId[] = applyBoth ? ['A', 'B'] : [rawId as PressId];
    const updated: PressState[] = [];
    for (const id of targets) {
      const next = sanitizePressPatch(state.presses[id], patch);
      state.presses[id] = next;
      updated.push(next);
      broadcast('press:updated', next);
    }
    schedulePersist();
    res.json({ updated });
  });

  // Update projector calibration for Press A or B
  app.put('/api/calibration/:pressId', (req: Request, res: Response) => {
    const rawId = String(req.params.pressId || '').toUpperCase();
    if (!isValidPressId(rawId)) {
      res.status(400).json({ error: 'Invalid press ID. Use A or B.' });
      return;
    }
    const next = sanitizeCalibrationPatch(state.calibrations[rawId], (req.body || {}) as Record<string, unknown>);
    state.calibrations[rawId] = next;
    schedulePersist();
    broadcast('calibration:updated', next);
    res.json(next);
  });

  app.post('/api/calibration/:pressId/reset', (req: Request, res: Response) => {
    const rawId = String(req.params.pressId || '').toUpperCase();
    if (!isValidPressId(rawId)) {
      res.status(400).json({ error: 'Invalid press ID. Use A or B.' });
      return;
    }
    const next = createInitialCalibration(rawId);
    state.calibrations[rawId] = next;
    schedulePersist();
    broadcast('calibration:updated', next);
    res.json(next);
  });

  // Upload artwork (base64 data URI persisted safely on disk)
  app.post('/api/artworks', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const dataUrl = String(body.dataUrl || '');
    const match = /^data:(image\/(?:png|jpeg|webp|gif|svg\+xml));base64,([A-Za-z0-9+/=\s]+)$/i.exec(dataUrl);
    if (!match) {
      res.status(400).json({ error: 'Please upload a valid PNG, JPG, WebP, GIF, or SVG image.' });
      return;
    }
    const mime = match[1].toLowerCase();
    const ext = ALLOWED_IMAGE_MIME_EXT[mime];
    if (!ext) {
      res.status(400).json({ error: 'Unsupported image format.' });
      return;
    }
    const buffer = Buffer.from(match[2], 'base64');
    if (buffer.byteLength === 0 || buffer.byteLength > MAX_UPLOAD_BYTES) {
      res.status(400).json({ error: 'Artwork file must be smaller than 12 MB.' });
      return;
    }

    const fileId = crypto.randomUUID();
    const filename = `${fileId}${ext}`;
    const resolved = path.resolve(UPLOADS_DIR, filename);
    if (!resolved.startsWith(UPLOADS_DIR + path.sep)) {
      res.status(400).json({ error: 'Invalid upload path.' });
      return;
    }
    fs.writeFileSync(resolved, buffer);

    const categoryRaw = String(body.category || 'Custom');
    const validCategories = ['Left Chest', 'Full Front', 'Full Back', 'Sleeve', 'Tag', 'Custom'] as const;
    const category = (validCategories.includes(categoryRaw as typeof validCategories[number])
      ? categoryRaw
      : 'Custom') as ArtworkItem['category'];

    const item: ArtworkItem = {
      id: `art-${fileId}`,
      name: String(body.name || `Upload${ext}`).slice(0, 120),
      url: `/api/uploads/${filename}`,
      aspectRatio: clamp(body.aspectRatio, 0.15, 6, 1),
      defaultWidthIn: clamp(body.defaultWidthIn, 1, 24, 10),
      defaultPresetId: String(body.defaultPresetId || 'full_front').slice(0, 40),
      category,
      source: 'upload',
      createdAt: new Date().toISOString(),
      notes: typeof body.notes === 'string' ? body.notes.slice(0, 200) : undefined,
    };

    state.artworks.unshift(item);
    schedulePersist();
    broadcast('artwork:created', item);
    res.status(201).json(item);
  });

  app.delete('/api/artworks/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const index = state.artworks.findIndex((a) => a.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Artwork not found' });
      return;
    }
    const [removed] = state.artworks.splice(index, 1);
    if (removed.url.startsWith('/api/uploads/')) {
      const filename = path.basename(removed.url);
      const resolved = path.resolve(UPLOADS_DIR, filename);
      if (resolved.startsWith(UPLOADS_DIR + path.sep) && fs.existsSync(resolved)) {
        try {
          fs.unlinkSync(resolved);
        } catch {
          // ignore cleanup failure
        }
      }
    }
    schedulePersist();
    broadcast('artwork:deleted', { id });
    res.json({ deleted: id });
  });

  // Custom QR / YoPrint barcode mappings
  app.post('/api/mappings', (req: Request, res: Response) => {
    const body = (req.body || {}) as Record<string, unknown>;
    const code = String(body.code || '').trim().slice(0, 120);
    if (!code) {
      res.status(400).json({ error: 'QR / Barcode string is required.' });
      return;
    }
    const rawFiles = Array.isArray(body.files) ? body.files : [];
    const files: JobFileEntry[] = rawFiles
      .filter((f): f is Record<string, unknown> => Boolean(f && typeof f === 'object'))
      .map((f) => ({
        id: String(f.id || crypto.randomUUID()),
        name: String(f.name || 'Production File').slice(0, 120),
        type: f.type === 'mockup' ? 'mockup' : 'production_file',
        url: isSafeImageUrl(f.url) ? f.url : INITIAL_ARTWORKS[0].url,
        aspectRatio: clamp(f.aspectRatio, 0.15, 6, 1),
        presetId: String(f.presetId || 'full_front').slice(0, 40),
        widthIn: clamp(f.widthIn, 1, 24, 10),
        notes: typeof f.notes === 'string' ? f.notes.slice(0, 200) : undefined,
      }));

    if (files.length === 0) {
      res.status(400).json({ error: 'Attach at least one artwork file to this QR code mapping.' });
      return;
    }

    const mapping: JobMapping = {
      id: `job-${crypto.randomUUID().slice(0, 8)}`,
      code,
      orderNumber: String(body.orderNumber || code).slice(0, 40),
      customerName: String(body.customerName || 'Custom Mapping').slice(0, 80),
      jobTitle: String(body.jobTitle || 'Mapped Press Job').slice(0, 100),
      garmentSummary: String(body.garmentSummary || 'Standard garment run').slice(0, 120),
      source: 'local',
      files,
      createdAt: new Date().toISOString(),
    };

    // Replace existing mapping with same code (case-insensitive)
    const existingIdx = state.mappings.findIndex((m) => m.code.toLowerCase() === code.toLowerCase());
    if (existingIdx >= 0) {
      state.mappings.splice(existingIdx, 1, mapping);
    } else {
      state.mappings.unshift(mapping);
    }
    schedulePersist();
    broadcast('mapping:updated', state.mappings);
    res.status(201).json(mapping);
  });

  app.delete('/api/mappings/:id', (req: Request, res: Response) => {
    const id = String(req.params.id || '');
    const index = state.mappings.findIndex((m) => m.id === id);
    if (index === -1) {
      res.status(404).json({ error: 'Mapping not found' });
      return;
    }
    state.mappings.splice(index, 1);
    schedulePersist();
    broadcast('mapping:updated', state.mappings);
    res.json({ deleted: id });
  });

  // YoPrint connection status (never exposes secrets)
  app.get('/api/yoprint/status', (_req: Request, res: Response) => {
    const cfg = getYoPrintAuthConfig();
    res.json({
      configured: cfg.restConfigured,
      teamSlug: cfg.teamSlug || null,
      hasAssetHostOverride: Boolean(process.env.YOPRINT_ASSET_HOST),
      mcpUrl: YOPRINT_MCP_URL,
      mcpTokenConfigured: cfg.mcpTokenConfigured,
      recommendedMode: cfg.mcpTokenConfigured ? 'mcp' : cfg.restConfigured ? 'rest' : 'local',
    });
  });

  // Live YoPrint MCP endpoint probe (strictly targets https://mcp.yoprint.com/mcp)
  app.post('/api/yoprint/mcp/probe', async (_req: Request, res: Response) => {
    const cfg = getYoPrintAuthConfig();
    try {
      const initResult = await callYoPrintMcp(
        'initialize',
        {
          protocolVersion: '2025-03-26',
          capabilities: {},
          clientInfo: { name: 'PlatenBeam', version: '1.0.0' },
        },
        cfg.mcpToken || undefined
      );

      if (initResult.status === 401 || initResult.status === 403) {
        res.json({
          reachable: true,
          status: initResult.status,
          url: YOPRINT_MCP_URL,
          requiresOAuth: true,
          authChallenge: initResult.authChallenge,
        });
        return;
      }

      if (initResult.ok && cfg.mcpToken) {
        const listResult = await callYoPrintMcp('tools/list', {}, cfg.mcpToken);
        const toolsArr =
          listResult.body &&
          typeof listResult.body.result === 'object' &&
          listResult.body.result !== null &&
          Array.isArray((listResult.body.result as { tools?: unknown[] }).tools)
            ? ((listResult.body.result as { tools: Array<{ name: string; description?: string }> }).tools)
            : [];
        res.json({
          reachable: true,
          status: initResult.status,
          url: YOPRINT_MCP_URL,
          requiresOAuth: false,
          authChallenge: null,
          toolsCount: toolsArr.length,
          tools: toolsArr.slice(0, 20).map((t) => ({ name: t.name, description: t.description })),
        });
        return;
      }

      res.json({
        reachable: true,
        status: initResult.status,
        url: YOPRINT_MCP_URL,
        requiresOAuth: !cfg.mcpToken,
        authChallenge: initResult.authChallenge,
      });
    } catch (err) {
      res.status(502).json({
        reachable: false,
        status: 0,
        url: YOPRINT_MCP_URL,
        requiresOAuth: true,
        authChallenge: null,
        error: err instanceof Error ? err.message : 'Unable to reach YoPrint MCP server',
      });
    }
  });

  // Safe image proxy for YoPrint artwork files (allowlisted HTTPS hosts only)
  app.get('/api/yoprint/file-proxy', async (req: Request, res: Response) => {
    const rawUrl = String(req.query.url || '').trim();
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      res.status(400).json({ error: 'Invalid artwork URL' });
      return;
    }
    if (parsed.protocol !== 'https:' || !isAllowedYoPrintAssetHost(parsed.hostname)) {
      res.status(403).json({ error: 'Artwork host is not on the YoPrint allowlist.' });
      return;
    }

    try {
      const cfg = getYoPrintAuthConfig();
      const headers: Record<string, string> = {};
      if (parsed.hostname.toLowerCase().endsWith('yoprint.com') && cfg.apiKey) {
        headers.Authorization = `Bearer ${cfg.apiKey}`;
      }
      const upstream = await fetch(parsed.toString(), {
        headers,
        signal: AbortSignal.timeout(12000),
      });
      if (!upstream.ok) {
        res.status(upstream.status).json({ error: `Upstream returned ${upstream.status}` });
        return;
      }
      const contentType = upstream.headers.get('content-type') || 'application/octet-stream';
      if (!contentType.startsWith('image/')) {
        res.status(415).json({ error: 'Proxied file is not an image.' });
        return;
      }
      const buf = Buffer.from(await upstream.arrayBuffer());
      if (buf.byteLength > MAX_UPLOAD_BYTES) {
        res.status(413).json({ error: 'Proxied artwork exceeds 12 MB limit.' });
        return;
      }
      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'private, max-age=300');
      res.send(buf);
    } catch {
      res.status(502).json({ error: 'Failed to load remote YoPrint artwork.' });
    }
  });

  // Decode scanned QR / barcode (checks local mappings first, then YoPrint MCP / REST API)
  app.post('/api/yoprint/decode', async (req: Request, res: Response) => {
    const rawCode = String(req.body?.code || '').trim();
    if (!rawCode) {
      res.status(400).json({ found: false, mode: 'local_mapping', code: '', message: 'Empty barcode string.' });
      return;
    }
    const cleanCode = rawCode.slice(0, 240);

    // 1. Check local / custom job mappings & sample jobs (fast shop-floor override)
    const localMatch = state.mappings.find(
      (m) =>
        m.code.toLowerCase() === cleanCode.toLowerCase() ||
        m.orderNumber.toLowerCase() === cleanCode.toLowerCase() ||
        cleanCode.toLowerCase().includes(m.orderNumber.toLowerCase())
    );
    if (localMatch) {
      broadcast('scan:received', { code: cleanCode, jobId: localMatch.id, jobTitle: localMatch.jobTitle });
      res.json({
        found: true,
        mode: localMatch.source === 'yoprint_sample' ? 'sample' : 'local_mapping',
        code: cleanCode,
        job: localMatch,
      });
      return;
    }

    const cfg = getYoPrintAuthConfig();

    // 2. Try YoPrint MCP (https://mcp.yoprint.com/mcp) if YOPRINT_MCP_TOKEN is configured
    if (cfg.mcpTokenConfigured) {
      try {
        const listRes = await callYoPrintMcp('tools/list', {}, cfg.mcpToken);
        const tools =
          listRes.body &&
          typeof listRes.body.result === 'object' &&
          listRes.body.result !== null &&
          Array.isArray((listRes.body.result as { tools?: unknown[] }).tools)
            ? ((listRes.body.result as { tools: Array<{ name: string; description?: string }> }).tools)
            : [];
        const barcodeTool = tools.find((t) => /barcode|decode|scan/i.test(t.name));
        const orderTool = tools.find((t) => /sales_order|order|job/i.test(t.name) && /get|find|lookup|read|search/i.test(t.name));

        if (barcodeTool || orderTool) {
          const targetTool = barcodeTool ?? orderTool!;
          const callRes = await callYoPrintMcp(
            'tools/call',
            {
              name: targetTool.name,
              arguments: barcodeTool
                ? { barcode: cleanCode, code: cleanCode }
                : { query: cleanCode, search: cleanCode, order_number: cleanCode },
            },
            cfg.mcpToken
          );
          if (callRes.ok && callRes.body && typeof callRes.body.result === 'object' && callRes.body.result !== null) {
            const resultObj = callRes.body.result as Record<string, unknown>;
            const files = extractFilesFromYoPrintObject(resultObj, cleanCode);
            if (files.length > 0) {
              const job: JobMapping = {
                id: `yp-mcp-${crypto.randomUUID().slice(0, 8)}`,
                code: cleanCode,
                orderNumber: String(resultObj.order_number || resultObj.visible_id || cleanCode),
                customerName: String(resultObj.customer_name || 'YoPrint MCP Order'),
                jobTitle: String(resultObj.name || resultObj.title || `Job ${cleanCode}`),
                garmentSummary: String(resultObj.description || 'Pulled live via mcp.yoprint.com'),
                source: 'yoprint_live',
                files,
                createdAt: new Date().toISOString(),
              };
              res.json({ found: true, mode: 'live', code: cleanCode, job });
              return;
            }
          }
        }
      } catch (err) {
        console.warn('YoPrint MCP decode fallback:', err instanceof Error ? err.message : err);
      }
    }

    // 3. Try YoPrint REST API (/v1/api/store/{team_slug}/decode_barcode)
    if (cfg.restConfigured) {
      try {
        const decodeUrl = `${YOPRINT_API_ORIGIN}/v1/api/store/${encodeURIComponent(cfg.teamSlug)}/decode_barcode`;
        const resp = await fetch(decodeUrl, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${cfg.apiKey}`,
            'Content-Type': 'application/json',
            Accept: 'application/json',
          },
          body: JSON.stringify({ barcode: cleanCode }),
          signal: AbortSignal.timeout(10000),
        });

        if (resp.ok) {
          const decoded = (await resp.json()) as Record<string, unknown>;
          const orderKey = String(decoded.order_unique_key || decoded.unique_key || decoded.sales_order_id || '');
          let details: Record<string, unknown> = decoded;

          if (orderKey) {
            const orderResp = await fetch(
              `${YOPRINT_API_ORIGIN}/v2/api/store/${encodeURIComponent(cfg.teamSlug)}/v2/sales_order/${encodeURIComponent(orderKey)}`,
              {
                headers: {
                  Authorization: `Bearer ${cfg.apiKey}`,
                  Accept: 'application/json',
                  'X-Yoprint-Decimal-Format': 'exact-v1',
                },
                signal: AbortSignal.timeout(10000),
              }
            );
            if (orderResp.ok) {
              details = (await orderResp.json()) as Record<string, unknown>;
            }
          }

          const files = extractFilesFromYoPrintObject(details, orderKey || cleanCode);
          if (files.length > 0) {
            const job: JobMapping = {
              id: `yp-live-${crypto.randomUUID().slice(0, 8)}`,
              code: cleanCode,
              orderNumber: String(details.visible_id || details.order_number || orderKey || cleanCode),
              customerName: String(details.customer_name || 'YoPrint Customer'),
              jobTitle: String(details.title || details.name || `Order ${orderKey || cleanCode}`),
              garmentSummary: String(details.status || 'Pulled live from YoPrint API'),
              source: 'yoprint_live',
              files,
              createdAt: new Date().toISOString(),
            };
            res.json({ found: true, mode: 'live', code: cleanCode, job });
            return;
          }

          res.json({
            found: false,
            mode: 'live',
            code: cleanCode,
            message: 'Decoded YoPrint record, but no image production files were attached to the response.',
          });
          return;
        }

        res.json({
          found: false,
          mode: 'live',
          code: cleanCode,
          message: `YoPrint API returned status ${resp.status} for code "${cleanCode}".`,
        });
        return;
      } catch (err) {
        res.status(502).json({
          found: false,
          mode: 'live',
          code: cleanCode,
          message: err instanceof Error ? err.message : 'Unable to reach YoPrint API.',
        });
        return;
      }
    }

    res.json({
      found: false,
      mode: 'local_mapping',
      code: cleanCode,
      message: `No local mapping matched "${cleanCode}". Map it below or set YOPRINT_MCP_TOKEN / YOPRINT_API_KEY in server Secrets for live lookup.`,
    });
  });

  // Broadcast remote trigger for testing or kiosk switching
  app.post('/api/broadcast/scan', (req: Request, res: Response) => {
    const code = String(req.body?.code || '').trim().slice(0, 240);
    if (!code) {
      res.status(400).json({ error: 'code required' });
      return;
    }
    broadcast('scan:received', { code, at: new Date().toISOString() });
    res.json({ ok: true, code });
  });

  // Safe allowlisted source-code ZIP archive download (zero secrets, zero shell commands)
  const CRC32_TABLE = new Uint32Array(256);
  for (let i = 0; i < 256; i++) {
    let c = i;
    for (let j = 0; j < 8; j++) {
      c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    CRC32_TABLE[i] = c >>> 0;
  }

  function crc32(buf: Buffer): number {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  }

  function collectAllowlistedProjectFiles(): Array<{ archivePath: string; fullPath: string }> {
    const allowedRootFiles = [
      '.env.example',
      '.gitignore',
      'index.html',
      'metadata.json',
      'package.json',
      'server.ts',
      'tsconfig.json',
      'vite.config.ts',
    ];
    const results: Array<{ archivePath: string; fullPath: string }> = [];
    for (const rel of allowedRootFiles) {
      const full = path.resolve(__dirname, rel);
      if (full.startsWith(__dirname + path.sep) && fs.existsSync(full) && fs.statSync(full).isFile()) {
        results.push({ archivePath: `platenbeam/${rel}`, fullPath: full });
      }
    }

    const srcRoot = path.resolve(__dirname, 'src');
    const walkSrc = (dir: string) => {
      if (!fs.existsSync(dir)) return;
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.resolve(dir, entry.name);
        if (!full.startsWith(srcRoot + path.sep)) continue;
        if (entry.isDirectory()) {
          walkSrc(full);
        } else if (entry.isFile()) {
          const relFromRoot = path.relative(__dirname, full).split(path.sep).join('/');
          results.push({ archivePath: `platenbeam/${relFromRoot}`, fullPath: full });
        }
      }
    };
    walkSrc(srcRoot);
    return results;
  }

  function buildSourceZipBuffer(): Buffer {
    const entries = collectAllowlistedProjectFiles();
    const localParts: Buffer[] = [];
    const centralParts: Buffer[] = [];
    let offset = 0;

    for (const item of entries) {
      const raw = fs.readFileSync(item.fullPath);
      const compressed = zlib.deflateRawSync(raw);
      const nameBuf = Buffer.from(item.archivePath, 'utf8');
      const crc = crc32(raw);

      const localHeader = Buffer.alloc(30);
      localHeader.writeUInt32LE(0x04034b50, 0);
      localHeader.writeUInt16LE(20, 4); // version needed
      localHeader.writeUInt16LE(0, 6);  // flags
      localHeader.writeUInt16LE(8, 8);  // deflate
      localHeader.writeUInt16LE(0, 10); // mod time
      localHeader.writeUInt16LE(0, 12); // mod date
      localHeader.writeUInt32LE(crc, 14);
      localHeader.writeUInt32LE(compressed.length, 18);
      localHeader.writeUInt32LE(raw.length, 22);
      localHeader.writeUInt16LE(nameBuf.length, 26);
      localHeader.writeUInt16LE(0, 28); // extra length

      localParts.push(localHeader, nameBuf, compressed);

      const centralHeader = Buffer.alloc(46);
      centralHeader.writeUInt32LE(0x02014b50, 0);
      centralHeader.writeUInt16LE(20, 4); // version made by
      centralHeader.writeUInt16LE(20, 6); // version needed
      centralHeader.writeUInt16LE(0, 8);  // flags
      centralHeader.writeUInt16LE(8, 10); // deflate
      centralHeader.writeUInt16LE(0, 12);
      centralHeader.writeUInt16LE(0, 14);
      centralHeader.writeUInt32LE(crc, 16);
      centralHeader.writeUInt32LE(compressed.length, 20);
      centralHeader.writeUInt32LE(raw.length, 24);
      centralHeader.writeUInt16LE(nameBuf.length, 28);
      centralHeader.writeUInt16LE(0, 30); // extra length
      centralHeader.writeUInt16LE(0, 32); // comment length
      centralHeader.writeUInt16LE(0, 34); // disk start
      centralHeader.writeUInt16LE(0, 36); // internal attr
      centralHeader.writeUInt32LE(0, 38); // external attr
      centralHeader.writeUInt32LE(offset, 42);

      centralParts.push(centralHeader, nameBuf);
      offset += localHeader.length + nameBuf.length + compressed.length;
    }

    const centralDirSize = centralParts.reduce((sum, b) => sum + b.length, 0);
    const eocd = Buffer.alloc(22);
    eocd.writeUInt32LE(0x06054b50, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(entries.length, 8);
    eocd.writeUInt16LE(entries.length, 10);
    eocd.writeUInt32LE(centralDirSize, 12);
    eocd.writeUInt32LE(offset, 16);
    eocd.writeUInt16LE(0, 20);

    return Buffer.concat([...localParts, ...centralParts, eocd]);
  }

  app.get('/api/export/zip', (_req: Request, res: Response) => {
    try {
      const zipBuf = buildSourceZipBuffer();
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="platenbeam.zip"');
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', String(zipBuf.length));
      res.send(zipBuf);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build ZIP archive.' });
    }
  });

  // Vite middleware in dev, static dist in prod
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`PlatenBeam server listening on http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
