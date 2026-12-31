export type PressId = 'A' | 'B';
export type ControlTarget = 'A' | 'B' | 'BOTH';

export type GarmentType = 'tee' | 'hoodie' | 'crewneck' | 'polo' | 'tote' | 'none';
export type GridColor = '#f59e0b' | '#22d3ee' | '#ffffff' | '#4ade80' | '#f43f5e';
export type BlendMode = 'screen' | 'normal' | 'outline';

export interface PlatenTemplate {
  id: string;
  name: string;
  shortLabel: string;
  widthIn: number;
  heightIn: number;
  cornerRadiusIn: number;
  description: string;
}

export interface PlacementPreset {
  id: string;
  label: string;
  shortLabel: string;
  defaultWidthIn: number;
  /** Offset from horizontal platen center in inches (+ right, - left) */
  getOffset: (platen: PlatenTemplate, artHeightIn: number) => {
    xIn: number;
    yIn: number;
    widthIn: number;
  };
  description: string;
}

export interface ArtworkItem {
  id: string;
  name: string;
  url: string;
  aspectRatio: number; // width / height
  defaultWidthIn: number;
  defaultPresetId: string;
  category: 'Left Chest' | 'Full Front' | 'Full Back' | 'Sleeve' | 'Tag' | 'Custom';
  source: 'upload' | 'sample' | 'yoprint';
  createdAt: string;
  notes?: string;
}

export interface PressArtworkPlacement {
  artworkId: string | null;
  artworkName: string;
  artworkUrl: string | null;
  widthIn: number;
  heightIn: number;
  /** Offset in inches from platen center (+ right, - left) */
  xIn: number;
  /** Offset in inches from top edge of platen down to artwork TOP edge */
  yFromTopIn: number;
  rotationDeg: number;
  flipH: boolean;
  flipV: boolean;
  opacity: number;
  brightness: number;
  contrast: number;
  blendMode: BlendMode;
  presetId: string;
  locked: boolean;
}

export interface PressDisplayOptions {
  showGrid: boolean;
  showHalfInchGrid: boolean;
  showCenterCrosshair: boolean;
  showCollarDropRuler: boolean;
  showGarmentOutline: boolean;
  showPlatenBorder: boolean;
  showDimensionsLabel: boolean;
  gridColor: GridColor;
  gridOpacity: number;
  garmentType: GarmentType;
  blackout: boolean;
}

export interface PressState {
  pressId: PressId;
  label: string;
  platenId: string;
  customPlatenW: number;
  customPlatenH: number;
  placement: PressArtworkPlacement;
  display: PressDisplayOptions;
  activeJobCode: string | null;
  activeJobTitle: string | null;
  updatedAt: string;
}

export interface CornerPoint {
  x: number; // percentage offset from nominal corner (-25 to +25)
  y: number;
}

export interface ProjectorCalibration {
  pressId: PressId;
  mountRotation: 0 | 90 | 180 | 270;
  flipH: boolean;
  flipV: boolean;
  scalePct: number;
  offsetXpx: number;
  offsetYpx: number;
  /** 4-corner keystone warp adjustments in viewport % relative to normal corners */
  corners: {
    tl: CornerPoint;
    tr: CornerPoint;
    br: CornerPoint;
    bl: CornerPoint;
  };
  showTestPattern: boolean;
  showStatusBadge: boolean;
  updatedAt: string;
}

export interface JobFileEntry {
  id: string;
  name: string;
  type: 'production_file' | 'mockup';
  url: string;
  aspectRatio: number;
  presetId: string;
  widthIn: number;
  notes?: string;
}

export interface JobMapping {
  id: string;
  code: string;
  orderNumber: string;
  customerName: string;
  jobTitle: string;
  garmentSummary: string;
  source: 'local' | 'yoprint_sample' | 'yoprint_live';
  files: JobFileEntry[];
  createdAt: string;
}

export interface PresenceSnapshot {
  controllers: number;
  pressA: number;
  pressB: number;
  total: number;
}

export interface StudioState {
  presses: Record<PressId, PressState>;
  calibrations: Record<PressId, ProjectorCalibration>;
  artworks: ArtworkItem[];
  mappings: JobMapping[];
  linkedMode: boolean;
  presence: PresenceSnapshot;
  serverTime: string;
}

export interface YoPrintDecodeResult {
  found: boolean;
  mode: 'live' | 'local_mapping' | 'sample';
  code: string;
  message?: string;
  job?: JobMapping;
}

export interface YoPrintStatus {
  configured: boolean;
  teamSlug: string | null;
  hasAssetHostOverride: boolean;
  mcpUrl: string;
  mcpTokenConfigured: boolean;
  recommendedMode: 'mcp' | 'rest' | 'local';
}

export interface YoPrintMcpProbeResult {
  reachable: boolean;
  status: number;
  url: string;
  requiresOAuth: boolean;
  authChallenge: string | null;
  toolsCount?: number;
  tools?: Array<{ name: string; description?: string }>;
  error?: string;
}
