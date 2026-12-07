import type {
  AssetEntry,
  AssetKind,
  DatasetModelStats,
  DatasetState,
  FaceGroup,
  SourcePrefixStats,
} from './types';

export const MODEL_EXT = new Set([
  'obj', 'ply', 'glb', 'gltf', 'fbx', 'stl', 'pcd', 'xyz', 'splat', 'ksplat', 'spz',
]);
export const IMAGE_EXT = new Set(['jpg', 'jpeg', 'png', 'webp', 'bmp', 'gif', 'avif']);
export const VIDEO_EXT = new Set(['mp4', 'webm', 'mov', 'm4v', 'mkv', 'ogv', 'avi']);

const TYPE_FOLDERS =
  /^(mesh|meshes|model|models|obj|objs|ply|plys|glb|images?|imgs?|photos?|rgb|high[_-]?stage|low[_-]?stage|textures?|tex|gaussians?|splats?|3dgs|gs|point_?clouds?|pcd|pc|clouds?|renders?|views?|videos?|vids?|turntables?|mp4|360)$/i;
const IMAGE_FOLDERS = /^images?$/i;

const DESCRIPTOR_TOKENS = new Set([
  'mesh', 'model', 'obj', 'ply', 'gs', 'gaussian', 'gaussians', 'splat', 'point', 'points', 'pc', 'pcd',
  'cloud', 'pointcloud', 'tex', 'texture', 'textured', 'front', 'frontal', 'img', 'image', 'rgb', 'albedo',
  'diffuse', 'recon', 'reconstruction', 'final', 'face', 'head', 'scan', 'photo', 'color', 'colour',
  'video', 'vid', 'turntable', '360', 'rotate', 'rotation', 'orbit', 'spin', 'render',
]);

export const extOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return i < 0 ? '' : name.slice(i + 1).toLowerCase();
};

const stemOf = (name: string): string => {
  const i = name.lastIndexOf('.');
  return i < 0 ? name : name.slice(0, i);
};

const natural = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

function makeEntry(file: File, path: string): AssetEntry {
  const normalizedPath = path.replace(/\\/g, '/');
  const ext = extOf(file.name);
  const kind: AssetKind = MODEL_EXT.has(ext)
    ? 'model'
    : VIDEO_EXT.has(ext)
      ? 'video'
      : IMAGE_EXT.has(ext)
        ? 'image'
        : 'other';
  return {
    file,
    path: normalizedPath,
    parts: normalizedPath.split('/'),
    name: file.name,
    ext,
    kind,
  };
}

function entriesFromFileList(fileList: FileList | File[]): AssetEntry[] {
  return Array.from(fileList).map((file) => {
    const rel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    return makeEntry(file, rel);
  });
}

interface WebkitEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (res: (f: File) => void, rej: (e: unknown) => void) => void;
  createReader?: () => {
    readEntries: (res: (entries: WebkitEntry[]) => void, rej: (e: unknown) => void) => void;
  };
}

export async function entriesFromDrop(dataTransfer: DataTransfer): Promise<AssetEntry[]> {
  const items = Array.from(dataTransfer.items || []);
  const roots = items
    .map((it) => {
      const fn = (it as DataTransferItem & { webkitGetAsEntry?: () => WebkitEntry | null }).webkitGetAsEntry;
      return fn ? fn.call(it) : null;
    })
    .filter((x): x is WebkitEntry => Boolean(x));

  if (!roots.length) return entriesFromFileList(dataTransfer.files);

  const out: AssetEntry[] = [];
  const walk = async (entry: WebkitEntry, prefix: string): Promise<void> => {
    if (entry.isFile && entry.file) {
      const file = await new Promise<File>((res, rej) => entry.file!(res, rej));
      out.push(makeEntry(file, prefix + file.name));
    } else if (entry.isDirectory && entry.createReader) {
      const reader = entry.createReader();
      for (;;) {
        const batch = await new Promise<WebkitEntry[]>((res, rej) => reader.readEntries(res, rej));
        if (!batch.length) break;
        for (const child of batch) await walk(child, prefix + entry.name + '/');
      }
    }
  };
  for (const r of roots) await walk(r, '');
  return out;
}

function detectMode(entries: AssetEntry[]): 'folder1' | 'folder2' | 'name' {
  const models = entries.filter((e) => e.kind === 'model' || e.kind === 'video');
  if (!models.length) return 'folder1';
  if (models.some((e) => e.parts.length >= 5 && /^models?$/i.test(e.parts[1]))) {
    return 'folder2';
  }
  if (models.some((e) => e.parts.length < 3)) return 'name';
  const lvl1 = new Set(models.map((e) => e.parts[1]));
  if ([...lvl1].every((n) => TYPE_FOLDERS.test(n))) {
    const deep = models.every((e) => e.parts.length >= 4);
    const lvl2 = new Set(models.map((e) => e.parts[2]));
    if (deep && ![...lvl2].every((n) => TYPE_FOLDERS.test(n))) return 'folder2';
    return 'name';
  }
  return 'folder1';
}

function nameKey(name: string): string {
  const stem = stemOf(name).toLowerCase();
  const tokens = stem.split(/[_\-.\s]+/).filter(Boolean);
  const kept = tokens.filter((t) => !DESCRIPTOR_TOKENS.has(t));
  return (kept.length ? kept : tokens).join('_') || stem;
}

function folderEntryId(entry: AssetEntry, depth: number): string {
  if (entry.parts.length >= 5 && /^models?$/i.test(entry.parts[1])) {
    return entry.parts[3];
  }
  if (entry.parts.length >= 4 && TYPE_FOLDERS.test(entry.parts[1])) return entry.parts[2];
  return entry.parts.length > depth + 1 ? entry.parts.slice(1, depth + 1).join('/') : '(gốc)';
}

function normalizeId(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]/g, '');
}

function matchImageId(
  entry: AssetEntry,
  exactIndex: Map<string, string[]>,
  ids: string[],
): string | null {
  const imageFolder = entry.parts.findIndex((part) => IMAGE_FOLDERS.test(part));
  const folderId =
    imageFolder >= 0 && imageFolder < entry.parts.length - 2 ? entry.parts[imageFolder + 1] : null;
  const candidates = [folderId, stemOf(entry.name), nameKey(entry.name)].filter(
    (v): v is string => Boolean(v),
  );

  const exactMatches = new Set<string>();
  for (const candidate of candidates) {
    const hits = exactIndex.get(normalizeId(candidate));
    if (hits) hits.forEach((h) => exactMatches.add(h));
  }
  if (exactMatches.size === 1) return [...exactMatches][0];

  const prefixMatches = new Set<string>();
  for (const candidate of candidates) {
    const normCand = normalizeId(candidate);
    if (!normCand) continue;
    for (const id of ids) {
      const normId = normalizeId(id);
      if (normId.startsWith(normCand) || normCand.startsWith(normId)) {
        prefixMatches.add(id);
      }
    }
  }
  return prefixMatches.size === 1 ? [...prefixMatches][0] : null;
}

function frontalScore(entry: AssetEntry): number {
  const n = entry.name.toLowerCase();
  const p = entry.path.toLowerCase();
  let s = 0;
  if (/front|frontal|chinh[_-]?dien|center|centre|neutral|straight/.test(n)) s += 100;
  if (/(^|[^a-z0-9])(cam|view|img|image|frame)?[_-]?0+([^0-9]|$)/.test(n)) s += 40;
  if (/(^|[^a-z])(face|rgb|photo|portrait|input|source|gt)([^a-z]|$)/.test(n)) s += 15;
  if (/tex|albedo|diffuse|(^|[^a-z])uv([^a-z]|$)|normal|mask|depth|seg|parsing|spec|rough|metal|(^|[^a-z])ao([^a-z]|$)|disp|bump|_n\./.test(n)) {
    s -= 80;
  }
  if (/textures?\//.test(p)) s -= 60;
  if (/left|right|side|back|profile|top|bottom/.test(n)) s -= 30;
  s -= entry.parts.length;
  return s;
}

const coverKey = (root: string, id: string) => `face3d:cover:${root}/${id}`;

function loadCoverOverride(root: string, id: string): string | null {
  if (typeof window === 'undefined') return null;
  try {
    return localStorage.getItem(coverKey(root, id));
  } catch {
    return null;
  }
}

export function saveCoverOverride(root: string, id: string, path: string): void {
  if (typeof window === 'undefined') return;
  try {
    localStorage.setItem(coverKey(root, id), path);
  } catch {
    // ignore storage quota errors
  }
}

function pickCover(images: AssetEntry[], rootName: string, id: string): AssetEntry | null {
  if (!images.length) return null;
  const saved = loadCoverOverride(rootName, id);
  if (saved) {
    const hit = images.find((im) => im.path === saved);
    if (hit) return hit;
  }
  let best = images[0];
  let bestScore = -Infinity;
  for (const im of images) {
    const sc = frontalScore(im);
    if (sc > bestScore) {
      best = im;
      bestScore = sc;
    }
  }
  return best;
}

const SOURCE_LABELS: Record<string, string> = {
  cfd: 'Chicago Face Database (CFD)',
  ff: 'FFHQ / Face Forensics (FF)',
  reviewed: 'UTKFace / Reviewed Faces',
};

export function buildDataset(
  rawEntries: AssetEntry[],
  mode: 'auto' | 'folder1' | 'folder2' | 'name' = 'auto',
  meta?: { baseUrl?: string; sourceLabel?: string },
): DatasetState {
  const entries = rawEntries.filter((e) => e.kind !== 'other' || ['mtl', 'bin'].includes(e.ext));
  const rootName = entries[0]?.parts.length > 1 ? entries[0].parts[0] : 'files';
  const resolved = mode === 'auto' ? detectMode(entries) : mode;

  const groups = new Map<string, { id: string; files: AssetEntry[] }>();
  const get = (id: string) => {
    let g = groups.get(id);
    if (!g) {
      g = { id, files: [] };
      groups.set(id, g);
    }
    return g;
  };

  if (resolved === 'folder1' || resolved === 'folder2') {
    const depth = resolved === 'folder1' ? 1 : 2;
    const modelIdSet = new Set<string>();
    for (const e of entries) {
      if (e.kind === 'model' || e.kind === 'video') {
        modelIdSet.add(folderEntryId(e, depth));
      }
    }
    const modelIds = [...modelIdSet].sort((a, b) => b.length - a.length);
    const exactIndex = new Map<string, string[]>();
    for (const id of modelIds) {
      const k = normalizeId(id);
      const arr = exactIndex.get(k);
      if (arr) arr.push(id);
      else exactIndex.set(k, [id]);
    }

    for (const e of entries) {
      let id: string | null = folderEntryId(e, depth);
      if (e.kind === 'image' && e.parts.some((part) => IMAGE_FOLDERS.test(part))) {
        id = matchImageId(e, exactIndex, modelIds);
        if (!id) continue;
      }
      get(id).files.push(e);
    }
  } else {
    const models = entries.filter((e) => e.kind === 'model');
    for (const m of models) get(nameKey(m.name)).files.push(m);
    const byKey = (k: string, keys: string[]) =>
      groups.has(k) ? k : keys.find((key) => k.startsWith(key) || key.startsWith(k));
    const modelKeys = [...groups.keys()].sort((a, b) => b.length - a.length);
    for (const v of entries) {
      if (v.kind !== 'video') continue;
      const k = nameKey(v.name);
      get(byKey(k, modelKeys) || k).files.push(v);
    }
    const keys = [...groups.keys()].sort((a, b) => b.length - a.length);
    const exactIndex = new Map<string, string[]>();
    for (const id of keys) {
      const k = normalizeId(id);
      const arr = exactIndex.get(k);
      if (arr) arr.push(id);
      else exactIndex.set(k, [id]);
    }

    for (const e of entries) {
      if (e.kind === 'model' || e.kind === 'video') continue;
      let id: string | null | undefined;
      if (e.kind === 'image' && e.parts.some((part) => IMAGE_FOLDERS.test(part))) {
        id = matchImageId(e, exactIndex, keys);
        if (!id) continue;
      } else {
        const k = nameKey(e.name);
        id = byKey(k, keys);
      }
      if (!id) {
        const dir = e.parts.slice(0, -1).join('/');
        const sameDir = entries.filter(
          (m) => (m.kind === 'model' || m.kind === 'video') && m.parts.slice(0, -1).join('/') === dir,
        );
        if (sameDir.length === 1) {
          id = [...groups.values()].find((g) => g.files.includes(sameDir[0]))?.id;
        }
      }
      if (id) groups.get(id)?.files.push(e);
    }
  }

  const allModelsSet = new Set<string>();

  const ids: FaceGroup[] = [...groups.values()]
    .map((raw) => {
      const models = raw.files
        .filter((f) => f.kind === 'model')
        .sort((a, b) => natural.compare(a.path, b.path));
      const videos = raw.files
        .filter((f) => f.kind === 'video')
        .sort((a, b) => natural.compare(a.path, b.path));
      const images = raw.files
        .filter((f) => f.kind === 'image')
        .sort((a, b) => natural.compare(a.path, b.path));
      const coverImages = images.filter((im) => im.parts.some((part) => IMAGE_FOLDERS.test(part)));
      const cover = pickCover(coverImages, rootName, raw.id);

      const modelsByMethod: Record<string, AssetEntry[]> = {};
      for (const m of [...models, ...videos]) {
        let mName = m.modelName || undefined;
        if (!mName && m.parts.length >= 5 && /^models?$/i.test(m.parts[1])) {
          mName = m.parts[2];
        }
        if (!mName) mName = m.kind === 'video' ? 'Video 360°' : 'default';
        m.modelName = mName;
        if (!modelsByMethod[mName]) modelsByMethod[mName] = [];
        modelsByMethod[mName].push(m);
        allModelsSet.add(mName);
      }

      return {
        id: raw.id,
        files: raw.files,
        models,
        videos,
        images,
        coverImages,
        cover,
        modelsByMethod,
      };
    })
    .filter((g) => g.models.length || g.videos.length || g.images.length)
    .sort((a, b) => natural.compare(a.id, b.id));

  const modelList = [...allModelsSet].sort();

  // Tính thống kê chi tiết cho từng model AI (dùng cho Trang chủ)
  const modelStats: DatasetModelStats[] = modelList.map((modelKey) => {
    let objectCount = 0;
    let model3dCount = 0;
    let videoCount = 0;
    let withCoverCount = 0;
    const formatsSet = new Set<string>();
    const sampleIds: string[] = [];
    const missingIds: string[] = [];

    for (const g of ids) {
      const outputs = g.modelsByMethod[modelKey];
      if (!outputs || !outputs.length) {
        missingIds.push(g.id);
        continue;
      }
      objectCount += 1;
      if (g.cover) withCoverCount += 1;
      if (sampleIds.length < 4 && g.cover) sampleIds.push(g.id);
      for (const out of outputs) {
        if (out.kind === 'model') model3dCount += 1;
        if (out.kind === 'video') videoCount += 1;
        if (out.ext) formatsSet.add(out.ext.toUpperCase());
      }
    }

    return {
      modelKey,
      objectCount,
      model3dCount,
      videoCount,
      formats: [...formatsSet].sort(),
      withCoverCount,
      sampleIds,
      missingIds,
    };
  });

  // Phân tích nguồn dữ liệu theo tiền tố ID (cfd__, ff__, reviewed__...)
  const prefixCounts = new Map<string, number>();
  for (const g of ids) {
    const prefix = g.id.includes('__') ? g.id.split('__')[0].toLowerCase() : 'other';
    prefixCounts.set(prefix, (prefixCounts.get(prefix) || 0) + 1);
  }
  const sourceBreakdown: SourcePrefixStats[] = [...prefixCounts.entries()]
    .map(([prefix, count]) => ({
      prefix,
      label: SOURCE_LABELS[prefix] || prefix.toUpperCase(),
      count,
    }))
    .sort((a, b) => b.count - a.count);

  const totalImages = rawEntries.filter(
    (e) => e.kind === 'image' && e.parts.some((p) => IMAGE_FOLDERS.test(p)),
  ).length;
  const total3DObjects = ids.reduce((acc, g) => acc + g.models.length, 0);
  const totalVideos = ids.reduce((acc, g) => acc + g.videos.length, 0);
  const multiModelIds = ids.filter((g) => Object.keys(g.modelsByMethod).length >= 2).length;

  return {
    rootName,
    mode: resolved,
    ids,
    models: modelList,
    modelStats,
    sourceBreakdown,
    totalImages,
    total3DObjects,
    totalVideos,
    totalUniqueIds: ids.length,
    multiModelIds,
    baseUrl: meta?.baseUrl || './',
    sourceLabel: meta?.sourceLabel || 'Local / Manifest',
  };
}
