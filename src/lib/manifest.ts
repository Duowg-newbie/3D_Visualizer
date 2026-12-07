import { IMAGE_EXT, MODEL_EXT, VIDEO_EXT, extOf } from './dataset';
import type { AssetEntry, AssetKind, ManifestJson } from './types';

export const HF_DATASET_REPO = 'DuowgDao/Result_infer_3D';
export const HF_BASE_URL = `https://huggingface.co/datasets/${HF_DATASET_REPO}/resolve/main/`;

const BASE_PATH = process.env.NEXT_PUBLIC_BASE_PATH || '';

function normalizeBaseUrl(baseUrl?: string): string {
  if (!baseUrl) return `${BASE_PATH}/`;
  return baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
}

function encodePathSegments(path: string): string {
  return path
    .split('/')
    .map((seg) => encodeURIComponent(seg))
    .join('/');
}

export function makeServerEntry(serverPath: string, baseUrl = '/'): AssetEntry {
  const isAbsolute = /^https?:\/\//i.test(serverPath);
  let relPath = serverPath;

  if (isAbsolute) {
    try {
      const u = new URL(serverPath);
      relPath = decodeURIComponent(u.pathname).replace(/^\/+/, '');
      const marker = relPath.indexOf('data/');
      if (marker >= 0) relPath = relPath.slice(marker);
    } catch {
      relPath = serverPath;
    }
  } else {
    relPath = serverPath.replace(/\\/g, '/').replace(/^\/+/, '');
  }

  const parts = relPath.split('/');
  const name = parts[parts.length - 1];
  const ext = extOf(name);
  const kind: AssetKind = MODEL_EXT.has(ext)
    ? 'model'
    : VIDEO_EXT.has(ext)
      ? 'video'
      : IMAGE_EXT.has(ext)
        ? 'image'
        : 'other';

  const url = isAbsolute ? serverPath : normalizeBaseUrl(baseUrl) + encodePathSegments(relPath);
  const modelName = parts.length >= 4 && parts[1] === 'models' ? parts[2] : null;

  return {
    file: null,
    serverUrl: url,
    path: relPath,
    parts,
    name,
    ext,
    kind,
    modelName,
    isServer: true,
  };
}

export async function fetchStaticManifest(): Promise<{
  entries: AssetEntry[];
  baseUrl: string;
  sourceLabel: string;
} | null> {
  try {
    const res = await fetch(`${BASE_PATH}/data/manifest.json`, { cache: 'no-cache' });
    if (!res.ok) return null;
    const data: ManifestJson | string[] = await res.json();
    const paths = Array.isArray(data) ? data : data.files;
    if (!Array.isArray(paths) || !paths.length) return null;

    const params =
      typeof window !== 'undefined' ? new URLSearchParams(window.location.search) : null;
    const sourceOverride = params?.get('source');
    let baseUrl = Array.isArray(data) ? `${BASE_PATH}/` : data.baseUrl || `${BASE_PATH}/`;
    if (sourceOverride === 'hf') baseUrl = HF_BASE_URL;
    else if (sourceOverride === 'local') baseUrl = `${BASE_PATH}/`;

    const resolvedBase = normalizeBaseUrl(baseUrl);
    const isHf = resolvedBase.includes('huggingface.co');

    return {
      entries: paths.map((p) => makeServerEntry(p, resolvedBase)),
      baseUrl: resolvedBase,
      sourceLabel: isHf ? `Hugging Face (${HF_DATASET_REPO})` : 'Local Server',
    };
  } catch {
    return null;
  }
}
