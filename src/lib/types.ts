export type AssetKind = 'model' | 'video' | 'image' | 'other';

export interface AssetEntry {
  file: File | null;
  serverUrl?: string;
  path: string;
  parts: string[];
  name: string;
  ext: string;
  kind: AssetKind;
  modelName?: string | null;
  isServer?: boolean;
}

export interface FaceGroup {
  id: string;
  files: AssetEntry[];
  models: AssetEntry[];
  videos: AssetEntry[];
  images: AssetEntry[];
  coverImages: AssetEntry[];
  cover: AssetEntry | null;
  modelsByMethod: Record<string, AssetEntry[]>;
}

export interface DatasetModelStats {
  modelKey: string;
  objectCount: number;
  model3dCount: number;
  videoCount: number;
  formats: string[];
  withCoverCount: number;
  sampleIds: string[];
  missingIds: string[];
}

export interface SourcePrefixStats {
  prefix: string;
  label: string;
  count: number;
}

export interface DatasetState {
  rootName: string;
  mode: string;
  ids: FaceGroup[];
  models: string[];
  modelStats: DatasetModelStats[];
  sourceBreakdown: SourcePrefixStats[];
  totalImages: number;
  total3DObjects: number;
  totalVideos: number;
  totalUniqueIds: number;
  multiModelIds: number;
  baseUrl: string;
  sourceLabel: string;
}

export interface ViewerSettings {
  shading: 'original' | 'shaded' | 'normal';
  wireframe: boolean;
  doubleSide: boolean;
  pointSize: number;
  light: number;
  bg: string;
  grid: boolean;
  axes: boolean;
  fov: number;
  autoRotate: boolean;
  rotateSpeed: number;
}

export interface ModelLoadInfo {
  file: string;
  type: string;
  size?: string;
  resolution?: string;
  duration?: string;
  vertices?: number;
  faces?: number;
  points?: number;
  splats?: number;
  mtl?: string;
  autoTexture?: string;
  uv?: boolean;
  missing?: string[];
}

export interface ManifestJson {
  version?: number;
  baseUrl?: string;
  models?: string[];
  files: string[];
}
