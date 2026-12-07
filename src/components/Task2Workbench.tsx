'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  AlertTriangle,
  ArrowLeft,
  Box,
  ChevronLeft,
  ChevronRight,
  Columns2,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  Pause,
  Play,
  RefreshCw,
  Search,
  Video,
} from 'lucide-react';
import { useDataset } from './DatasetProvider';
import { Lightbox } from './Lightbox';
import { getDefaultRotationForModel, getModelMetadata } from '@/lib/models-config';
import { ThreeViewer } from '@/lib/three-viewer';
import type { AssetEntry, FaceGroup } from '@/lib/types';

const PAGE_SIZE = 30;
const LAST_TASK2_MODEL_KEY = 'face3d:lastTask2Model';

function pickTask2Output(group: FaceGroup, modelKey: string): AssetEntry | null {
  const outputs = group.modelsByMethod[modelKey];
  if (!outputs || !outputs.length) return null;
  // Ưu tiên video (.mp4) nếu model đã render sẵn; nếu chỉ có 3D (.ply/.splat) thì quay turntable 360°
  return outputs.find((m) => m.kind === 'video') || outputs[0];
}

export function Task2Workbench() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { dataset, loading: datasetLoading, error: datasetError, urlOf, setCoverImage } =
    useDataset();

  const urlModelParam = searchParams.get('model') || searchParams.get('filter') || '';
  const urlIdParam = searchParams.get('id') || '';
  const urlMultiParam = searchParams.get('multi') === '1';

  // Layout & mode state
  const [leftOpen, setLeftOpen] = useState(true);
  const [compareMode, setCompareMode] = useState(urlMultiParam);
  const [onlyCommonIds, setOnlyCommonIds] = useState(urlMultiParam);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // Selection & filtering
  const [modelAKey, setModelAKey] = useState<string>('');
  const [modelBKey, setModelBKey] = useState<string>('');
  const [availabilityFilter, setAvailabilityFilter] = useState<'available' | 'missing'>('available');
  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>(urlIdParam);

  // Viewer status
  const [loadingA, setLoadingA] = useState(false);
  const [errorA, setErrorA] = useState<string | null>(null);
  const [loadingB, setLoadingB] = useState(false);
  const [errorB, setErrorB] = useState<string | null>(null);

  // 360° Timeline state (dùng DOM ref cho slider & nhãn góc để tránh React re-render 60fps gây lag video)
  const [isPlaying, setIsPlaying] = useState(true);
  const [tlSpeed, setTlSpeed] = useState(6);
  const [recordingText, setRecordingText] = useState<string | null>(null);
  const sliderRef = useRef<HTMLInputElement | null>(null);
  const angleLabelRef = useRef<HTMLSpanElement | null>(null);

  const syncTimelineUI = useCallback((deg: number) => {
    const norm = ((Math.round(deg) % 360) + 360) % 360;
    if (sliderRef.current) sliderRef.current.value = String(norm);
    if (angleLabelRef.current) angleLabelRef.current.textContent = `${norm}°`;
  }, []);

  // 2D Reference Image Zoom/Pan
  const [zoom2D, setZoom2D] = useState(1);
  const [pan2D, setPan2D] = useState({ x: 0, y: 0 });
  const [dragging2D, setDragging2D] = useState(false);
  const zoom2DRef = useRef(zoom2D);
  zoom2DRef.current = zoom2D;
  const pane2DRef = useRef<HTMLDivElement | null>(null);
  const drag2DRef = useRef({ active: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });

  const [viewerAReady, setViewerAReady] = useState(false);
  const [viewerBReady, setViewerBReady] = useState(false);
  const canvasWrapARef = useRef<HTMLDivElement | null>(null);
  const canvasWrapBRef = useRef<HTMLDivElement | null>(null);
  const viewerARef = useRef<ThreeViewer | null>(null);
  const viewerBRef = useRef<ThreeViewer | null>(null);

  const datasetReady = Boolean(dataset && !datasetLoading && !datasetError);

  useEffect(() => {
    if (urlIdParam) setSelectedId(urlIdParam);
  }, [urlIdParam]);

  // Khóa cuộn body ở chế độ Workbench trên desktop
  useEffect(() => {
    const shell = document.querySelector('.app-shell');
    shell?.classList.add('viewer-locked');
    return () => {
      shell?.classList.remove('viewer-locked');
    };
  }, []);

  // Danh sách model sắp xếp ưu tiên model có video lên trước, sẵn sàng mở rộng 10+ model
  const availableModels = useMemo(() => {
    if (!dataset) return [];
    return [...dataset.modelStats].sort((a, b) => {
      if (b.videoCount !== a.videoCount) return b.videoCount - a.videoCount;
      return b.objectCount - a.objectCount;
    });
  }, [dataset]);

  const modelKeys = useMemo(() => availableModels.map((m) => m.modelKey), [availableModels]);

  // Chọn Model A mặc định (ưu tiên URL -> localStorage -> model đầu tiên)
  useEffect(() => {
    if (!modelKeys.length) return;
    let candidate = urlModelParam;
    if (candidate.includes('/')) {
      const parts = candidate.split('/');
      if (parts.length >= 4 && parts[1] === 'models') candidate = parts[2];
    }
    if (candidate && modelKeys.includes(candidate)) {
      setModelAKey(candidate);
      try {
        localStorage.setItem(LAST_TASK2_MODEL_KEY, candidate);
      } catch {
        // ignore
      }
      return;
    }
    setModelAKey((prev) => {
      if (prev && modelKeys.includes(prev)) return prev;
      let saved = '';
      try {
        saved = localStorage.getItem(LAST_TASK2_MODEL_KEY) || '';
      } catch {
        // ignore
      }
      return (saved && modelKeys.includes(saved) ? saved : modelKeys[0]) || '';
    });
  }, [modelKeys, urlModelParam]);

  const activeModelA = useMemo(() => {
    if (modelAKey && modelKeys.includes(modelAKey)) return modelAKey;
    return modelKeys[0] || '';
  }, [modelAKey, modelKeys]);

  // Đảm bảo Model B luôn khác Model A khi có >= 2 model
  useEffect(() => {
    if (!modelKeys.length) return;
    const others = modelKeys.filter((k) => k !== activeModelA);
    if (!others.length) {
      setModelBKey('');
      return;
    }
    setModelBKey((prev) => (prev && prev !== activeModelA && others.includes(prev) ? prev : others[0]));
  }, [modelKeys, activeModelA]);

  const activeModelB = useMemo(() => {
    if (!compareMode) return '';
    if (modelBKey && modelBKey !== activeModelA && modelKeys.includes(modelBKey)) return modelBKey;
    return modelKeys.find((k) => k !== activeModelA) || '';
  }, [compareMode, modelBKey, activeModelA, modelKeys]);

  // Tất cả ID thuộc Model A (có kết quả) và các ID chưa chạy infer của Model A
  const modelAGroups = useMemo(() => {
    if (!dataset || !activeModelA) return [];
    return dataset.ids.filter((g) => Boolean(pickTask2Output(g, activeModelA)));
  }, [dataset, activeModelA]);

  const missingModelAGroups = useMemo(() => {
    if (!dataset || !activeModelA) return [];
    return dataset.ids.filter((g) => !pickTask2Output(g, activeModelA));
  }, [dataset, activeModelA]);

  useEffect(() => {
    if (availabilityFilter === 'missing' && missingModelAGroups.length === 0) {
      setAvailabilityFilter('available');
    }
  }, [availabilityFilter, missingModelAGroups.length]);

  const activePoolGroups = useMemo(
    () => (availabilityFilter === 'missing' ? missingModelAGroups : modelAGroups),
    [availabilityFilter, missingModelAGroups, modelAGroups],
  );

  const commonCount = useMemo(() => {
    if (!activeModelB) return 0;
    return activePoolGroups.filter((g) => Boolean(pickTask2Output(g, activeModelB))).length;
  }, [activePoolGroups, activeModelB]);

  const sourcePrefixes = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of activePoolGroups) {
      const prefix = g.id.includes('__') ? g.id.split('__')[0].toLowerCase() : 'other';
      map.set(prefix, (map.get(prefix) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [activePoolGroups]);

  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return activePoolGroups.filter((g) => {
      if (q && !g.id.toLowerCase().includes(q)) return false;
      if (sourceFilter) {
        const prefix = g.id.includes('__') ? g.id.split('__')[0].toLowerCase() : 'other';
        if (prefix !== sourceFilter) return false;
      }
      if (compareMode && onlyCommonIds && activeModelB) {
        if (!pickTask2Output(g, activeModelB)) return false;
      }
      return true;
    });
  }, [activePoolGroups, query, sourceFilter, compareMode, onlyCommonIds, activeModelB]);

  const currentGroup: FaceGroup | null = useMemo(() => {
    if (!filteredGroups.length) {
      if (selectedId) {
        return activePoolGroups.find((g) => g.id === selectedId) || activePoolGroups[0] || null;
      }
      return activePoolGroups[0] || null;
    }
    if (selectedId) {
      const hit = filteredGroups.find((g) => g.id === selectedId);
      if (hit) return hit;
    }
    return filteredGroups[0];
  }, [filteredGroups, activePoolGroups, selectedId]);

  const currentIndex = useMemo(() => {
    if (!currentGroup) return -1;
    return filteredGroups.findIndex((g) => g.id === currentGroup.id);
  }, [filteredGroups, currentGroup]);

  const currentEntryA: AssetEntry | null = useMemo(() => {
    if (!currentGroup || !activeModelA) return null;
    return pickTask2Output(currentGroup, activeModelA);
  }, [currentGroup, activeModelA]);

  const currentEntryB: AssetEntry | null = useMemo(() => {
    if (!compareMode || !currentGroup || !activeModelB) return null;
    return pickTask2Output(currentGroup, activeModelB);
  }, [compareMode, currentGroup, activeModelB]);

  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / PAGE_SIZE));

  useEffect(() => {
    if (currentIndex >= 0) {
      const targetPage = Math.floor(currentIndex / PAGE_SIZE) + 1;
      setPage((prev) => (prev === targetPage ? prev : targetPage));
    } else {
      setPage(1);
    }
  }, [currentIndex]);

  useEffect(() => {
    if (page > totalPages) setPage(totalPages);
  }, [page, totalPages]);

  const pageGroups = useMemo(() => {
    const start = (page - 1) * PAGE_SIZE;
    return filteredGroups.slice(start, start + PAGE_SIZE);
  }, [filteredGroups, page]);

  // Khởi tạo Viewer A & Viewer B sau khi DOM sẵn sàng (fix blank canvas khi F5 trực tiếp)
  useEffect(() => {
    if (!datasetReady) return;
    const wrapA = canvasWrapARef.current;
    if (!wrapA) return;
    const vA = new ThreeViewer(wrapA);
    vA.onAngleChange = (deg, fromUser) => {
      syncTimelineUI(deg);
      if (fromUser) {
        const vB = viewerBRef.current;
        if (vB && (vB.object || vB.isVideo)) {
          vB.setYawDeg(deg);
        }
      }
    };
    viewerARef.current = vA;
    setViewerAReady(true);
    return () => {
      vA.dispose();
      viewerARef.current = null;
      setViewerAReady(false);
    };
  }, [datasetReady, syncTimelineUI]);

  useEffect(() => {
    if (!datasetReady) return;
    const wrapB = canvasWrapBRef.current;
    if (!wrapB) return;
    const vB = new ThreeViewer(wrapB);
    vB.onAngleChange = (deg, fromUser) => {
      if (fromUser) {
        syncTimelineUI(deg);
        const vA = viewerARef.current;
        if (vA && (vA.object || vA.isVideo)) {
          vA.setYawDeg(deg);
        }
      }
    };
    viewerBRef.current = vB;
    setViewerBReady(true);
    return () => {
      vB.dispose();
      viewerBRef.current = null;
      setViewerBReady(false);
    };
  }, [datasetReady, syncTimelineUI]);

  // Resize mượt khi đóng/mở sidebar trái hoặc bật/tắt so sánh 2 model
  useEffect(() => {
    const timer = setTimeout(() => {
      viewerARef.current?.resize();
      viewerBRef.current?.resize();
    }, 60);
    return () => clearTimeout(timer);
  }, [leftOpen, compareMode, currentEntryB?.path]);

  // Nạp Model A
  useEffect(() => {
    const vA = viewerARef.current;
    if (!viewerAReady || !vA) return;
    if (!currentGroup || !currentEntryA) {
      vA.clear().catch(() => {});
      setLoadingA(false);
      setErrorA(null);
      return;
    }

    let cancelled = false;
    setLoadingA(true);
    setErrorA(null);
    const defaultRot = getDefaultRotationForModel(currentEntryA.modelName);

    vA.load(currentEntryA, currentGroup.files, defaultRot)
      .then(() => {
        if (cancelled) return;
        vA.setBackground('#12141a');
        vA.setGrid(false);
        vA.setAxes(false);
        vA.setRotateDirection(1);
        vA.setRotateSpeed(tlSpeed);
        vA.setAutoRotate(true);
        setIsPlaying(true);
        if (!vA.isVideo && vA.object) vA.frame('front');
        const yaw = vA.getCurrentYawDeg();
        syncTimelineUI(yaw);
        viewerBRef.current?.setYawDeg(yaw);
        vA.resize();
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setErrorA(`Không tải được ${currentEntryA.name}\n${err?.message || err}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingA(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerAReady, currentGroup?.id, currentEntryA?.path]);

  // Nạp Model B khi bật So sánh 2 Model
  useEffect(() => {
    const vB = viewerBRef.current;
    const vA = viewerARef.current;
    if (!viewerBReady || !vB) return;

    if (!compareMode || !currentGroup || !currentEntryB) {
      vB.clear().catch(() => {});
      setLoadingB(false);
      setErrorB(null);
      return;
    }

    let cancelled = false;
    setLoadingB(true);
    setErrorB(null);
    const defaultRotB = getDefaultRotationForModel(currentEntryB.modelName);

    vB.load(currentEntryB, currentGroup.files, defaultRotB)
      .then(() => {
        if (cancelled) return;
        vB.setBackground('#12141a');
        vB.setGrid(false);
        vB.setAxes(false);
        vB.setRotateDirection(vA?.spin.dir || 1);
        vB.setRotateSpeed(tlSpeed);
        vB.setAutoRotate(vA ? vA.spin.on : isPlaying);
        if (!vB.isVideo && vB.object) vB.frame('front');
        if (vA) vB.setYawDeg(vA.getCurrentYawDeg());
        vB.resize();
        vA?.resize();
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setErrorB(`Không tải được Model B: ${err?.message || err}`);
      })
      .finally(() => {
        if (!cancelled) setLoadingB(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerBReady, compareMode, currentGroup?.id, currentEntryB?.path]);

  // Reset zoom 2D khi đổi ảnh
  useEffect(() => {
    setZoom2D(1);
    setPan2D({ x: 0, y: 0 });
  }, [currentGroup?.id]);

  // Kéo rê ảnh 2D
  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!drag2DRef.current.active) return;
      setPan2D({
        x: drag2DRef.current.startPanX + (e.clientX - drag2DRef.current.startX),
        y: drag2DRef.current.startPanY + (e.clientY - drag2DRef.current.startY),
      });
    };
    const onUp = () => {
      if (!drag2DRef.current.active) return;
      drag2DRef.current.active = false;
      setDragging2D(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const updateZoom2D = useCallback((next: number, pivotX?: number, pivotY?: number) => {
    const prevZoom = zoom2DRef.current;
    const clamped = Math.min(6, Math.max(0.4, next));
    if (pivotX !== undefined && pivotY !== undefined && clamped !== prevZoom) {
      const scale = clamped / prevZoom;
      setPan2D((prev) => ({
        x: pivotX + (prev.x - pivotX) * scale,
        y: pivotY + (prev.y - pivotY) * scale,
      }));
    }
    if (clamped === 1) setPan2D({ x: 0, y: 0 });
    zoom2DRef.current = clamped;
    setZoom2D(clamped);
  }, []);

  // Zoom ảnh 2D bằng con lăn chuột (native non-passive listener để không gây lỗi passive preventDefault)
  useEffect(() => {
    const pane = pane2DRef.current;
    if (!datasetReady || !pane) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = pane.getBoundingClientRect();
      const px = e.clientX - rect.left - rect.width / 2;
      const py = e.clientY - rect.top - rect.height / 2;
      updateZoom2D(zoom2DRef.current * (e.deltaY < 0 ? 1.15 : 1 / 1.15), px, py);
    };
    pane.addEventListener('wheel', onWheel, { passive: false });
    return () => pane.removeEventListener('wheel', onWheel);
  }, [datasetReady, updateZoom2D]);

  const stepGroup = useCallback(
    (delta: number) => {
      if (!filteredGroups.length) return;
      const idx = currentIndex >= 0 ? currentIndex : 0;
      const next = filteredGroups[(idx + delta + filteredGroups.length) % filteredGroups.length];
      if (next) setSelectedId(next.id);
    },
    [filteredGroups, currentIndex],
  );

  const togglePlay = useCallback(() => {
    const vA = viewerARef.current;
    const vB = viewerBRef.current;
    if (!vA) return;
    const next = !isPlaying;
    vA.setAutoRotate(next);
    vB?.setAutoRotate(next);
    setIsPlaying(next);
  }, [isPlaying]);

  const handleExportVideo = async () => {
    const vA = viewerARef.current;
    if (!vA) return;
    setRecordingText('Đang xuất… 0%');
    try {
      const duration = 60 / tlSpeed;
      const { blob, ext } = await vA.recordTurntable(duration, (p) => {
        setRecordingText(`Đang xuất… ${Math.round(p * 100)}%`);
      });
      setRecordingText('✓ Đang tải…');
      const u = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = u;
      a.download = `${currentGroup?.id || 'turntable'}_${activeModelA}_360.${ext}`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(u), 10000);
    } catch {
      setRecordingText('✗ Lỗi xuất video');
    } finally {
      setTimeout(() => setRecordingText(null), 4000);
    }
  };

  // Phím tắt cho Task 2
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && lightboxOpen) {
        setLightboxOpen(false);
        return;
      }
      if (lightboxOpen) return;
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT')) return;

      if (e.key === 'PageDown') {
        e.preventDefault();
        stepGroup(1);
      } else if (e.key === 'PageUp') {
        e.preventDefault();
        stepGroup(-1);
      } else if (e.key === ' ') {
        e.preventDefault();
        togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const vA = viewerARef.current;
        const vB = viewerBRef.current;
        vA?.setAutoRotate(false);
        vB?.setAutoRotate(false);
        setIsPlaying(false);
        const step = e.key === 'ArrowLeft' ? -5 : 5;
        const nextDeg = ((vA?.getCurrentYawDeg() ?? 0) + step + 360) % 360;
        vA?.setYawDeg(nextDeg);
        vB?.setYawDeg(nextDeg);
        syncTimelineUI(nextDeg);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen, stepGroup, togglePlay, syncTimelineUI]);

  if (datasetLoading) {
    return (
      <main className="wb-empty-wrap">
        <div className="empty-box">
          <h2>Đang tải không gian Video 360°…</h2>
        </div>
      </main>
    );
  }

  if (datasetError || !dataset) {
    return (
      <main className="wb-empty-wrap">
        <div className="empty-box">
          <h2>Không tải được dữ liệu</h2>
          <p className="muted">{datasetError || 'Kiểm tra file public/data/manifest.json.'}</p>
        </div>
      </main>
    );
  }

  const metaA = getModelMetadata(activeModelA);
  const metaB = activeModelB ? getModelMetadata(activeModelB) : null;
  const canCompare = modelKeys.length >= 2;
  const first3DOfCurrent = currentGroup?.models[0] || null;

  return (
    <div className="wb-root">
      {/* ==================== CỘT TRÁI: DANH SÁCH ẢNH ==================== */}
      {leftOpen && (
        <aside className="wb-left">
          <div className="wb-left-head">
            <div className="wb-left-title">
              <strong>Danh sách ảnh</strong>
              <span className="wb-count-pill">{filteredGroups.length}</span>
            </div>
            <button
              type="button"
              className="btn sm icon"
              title="Thu gọn danh sách ảnh để mở rộng khung xem"
              onClick={() => setLeftOpen(false)}
            >
              <PanelLeftClose size={15} />
            </button>
          </div>

          <div className="wb-left-controls">
            {/* Dropdown chọn Model A — sẵn sàng cho 10+ model */}
            <select
              value={activeModelA}
              title="Chọn Model hiển thị chính"
              onChange={(e) => {
                const next = e.target.value;
                setModelAKey(next);
                try {
                  localStorage.setItem(LAST_TASK2_MODEL_KEY, next);
                } catch {
                  // ignore
                }
              }}
            >
              {availableModels.map((stat) => {
                const m = getModelMetadata(stat.modelKey);
                const kindTag = stat.videoCount > 0 ? 'Video' : '3D 360°';
                return (
                  <option key={stat.modelKey} value={stat.modelKey}>
                    {m.displayName} · {kindTag} ({stat.objectCount})
                  </option>
                );
              })}
            </select>

            {/* Chuyển nhanh giữa danh sách có kết quả và danh sách chưa infer (nếu model còn thiếu ảnh) */}
            {missingModelAGroups.length > 0 && (
              <div className="t2-avail-tabs" role="tablist" aria-label="Lọc trạng thái infer">
                <button
                  type="button"
                  role="tab"
                  aria-selected={availabilityFilter === 'available'}
                  className={`t2-avail-tab ${availabilityFilter === 'available' ? 'active' : ''}`}
                  onClick={() => {
                    setAvailabilityFilter('available');
                    setPage(1);
                  }}
                >
                  Có kết quả ({modelAGroups.length})
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={availabilityFilter === 'missing'}
                  className={`t2-avail-tab warn ${availabilityFilter === 'missing' ? 'active' : ''}`}
                  onClick={() => {
                    setAvailabilityFilter('missing');
                    setSourceFilter('');
                    setPage(1);
                  }}
                  title={
                    metaA.missingReason ||
                    `Xem ${missingModelAGroups.length} ảnh chưa chạy infer của ${metaA.displayName}`
                  }
                >
                  <AlertTriangle size={11} />
                  <span>Chưa infer ({missingModelAGroups.length})</span>
                </button>
              </div>
            )}

            {/* Tìm kiếm ID */}
            <div className="wb-search-wrap">
              <Search size={13} className="wb-search-icon" />
              <input
                type="search"
                placeholder="Tìm theo ID ảnh…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {/* Lọc nguồn ảnh */}
            <select
              value={sourceFilter}
              onChange={(e) => setSourceFilter(e.target.value)}
              title="Lọc theo tập ảnh nguồn"
            >
              <option value="">Tất cả nguồn ảnh</option>
              {sourcePrefixes.map(([prefix, count]) => (
                <option key={prefix} value={prefix}>
                  {prefix.toUpperCase()} ({count})
                </option>
              ))}
            </select>

            {/* Khi bật chế độ So sánh: lọc nhanh ID có đủ cả 2 model */}
            {compareMode && activeModelB && (
              <label className="check t2-common-check">
                <input
                  type="checkbox"
                  checked={onlyCommonIds}
                  onChange={(e) => setOnlyCommonIds(e.target.checked)}
                />
                <span>
                  Chỉ ID có cả 2 model ({commonCount})
                </span>
              </label>
            )}
          </div>

          {/* Lưới 3 cột ảnh nhỏ */}
          <div className="wb-thumb-scroll">
            {pageGroups.length === 0 ? (
              <div className="wb-no-items">Không có ảnh phù hợp bộ lọc.</div>
            ) : (
              <div className="wb-thumb-grid">
                {pageGroups.map((g, i) => {
                  const globalIdx = (page - 1) * PAGE_SIZE + i + 1;
                  const isSelected = currentGroup?.id === g.id;
                  const isMissingA = !pickTask2Output(g, activeModelA);
                  const hasBoth =
                    compareMode && activeModelB ? Boolean(pickTask2Output(g, activeModelB)) : false;
                  return (
                    <button
                      key={g.id}
                      type="button"
                      className={`wb-thumb-item ${isSelected ? 'selected' : ''}`}
                      title={
                        isMissingA
                          ? `${g.id} — Chưa có kết quả ${metaA.displayName}`
                          : g.id
                      }
                      onClick={() => setSelectedId(g.id)}
                    >
                      {g.cover ? (
                        <img src={urlOf(g.cover)} alt={g.id} loading="lazy" />
                      ) : (
                        <span className="noimg">N/A</span>
                      )}
                      <span className="wb-thumb-idx">{globalIdx}</span>
                      {isMissingA ? (
                        <span
                          className="wb-thumb-dot fail"
                          title={`Chưa chạy được infer cho ${metaA.displayName}`}
                        />
                      ) : (
                        compareMode && (
                          <span
                            className={`wb-thumb-dot ${hasBoth ? 'pass' : 'unset'}`}
                            title={
                              hasBoth
                                ? `Có đủ ${metaA.displayName} & ${metaB?.displayName}`
                                : `Chưa có dữ liệu ${metaB?.displayName}`
                            }
                          />
                        )
                      )}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Phân trang */}
          <div className="wb-left-foot">
            <div className="wb-pager">
              <button
                type="button"
                className="btn sm icon"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
              >
                <ChevronLeft size={14} />
              </button>
              <span>
                Trang <strong>{page}</strong> / {totalPages}
              </span>
              <button
                type="button"
                className="btn sm icon"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
              >
                <ChevronRight size={14} />
              </button>
            </div>
            <div className="wb-progress-text">
              {compareMode && metaB ? (
                <>
                  So sánh: <strong>{metaA.displayName}</strong> vs <strong>{metaB.displayName}</strong>
                </>
              ) : (
                <>
                  Đang xem: <strong>{metaA.displayName}</strong> ({modelAGroups.length} ảnh)
                </>
              )}
            </div>
          </div>
        </aside>
      )}

      {/* ==================== VÙNG CHÍNH: ẢNH GỐC 2D + VIDEO 360° (1 hoặc 2 MODEL) ==================== */}
      <main className="wb-center">
        {/* Thanh tiêu đề trên */}
        <div className="wb-center-head">
          <div className="wb-center-head-left">
            {!leftOpen && (
              <button
                type="button"
                className="btn sm"
                title="Mở lại danh sách ảnh"
                onClick={() => setLeftOpen(true)}
              >
                <PanelLeftOpen size={14} />
                <span>Danh sách</span>
              </button>
            )}
            <span className="wb-idx-label">
              Ảnh{' '}
              <strong>
                {currentIndex >= 0 ? currentIndex + 1 : 0} / {filteredGroups.length}
              </strong>
            </span>
            <span className="wb-center-id" title={currentGroup?.id || ''}>
              {currentGroup?.id || '—'}
            </span>
          </div>

          <div className="wb-center-head-right">
            {/* Nút chuyển đổi rõ ràng giữa Xem đơn 1 Model và So sánh 2 Model */}
            {canCompare && !compareMode && (
              <button
                type="button"
                className="btn sm primary"
                onClick={() => {
                  setCompareMode(true);
                  setOnlyCommonIds(true);
                }}
                title="Mở chế độ so sánh song song 2 Model cùng ảnh gốc 2D"
              >
                <Columns2 size={14} />
                <span>So sánh 2 Model</span>
              </button>
            )}

            {compareMode && canCompare && (
              <>
                <div className="t2-vs-picker">
                  <span className="compare-vs">vs</span>
                  <select
                    className="select-model"
                    value={activeModelB}
                    title="Chọn Model B để so sánh song song"
                    onChange={(e) => setModelBKey(e.target.value)}
                  >
                    {availableModels
                      .filter((s) => s.modelKey !== activeModelA)
                      .map((stat) => {
                        const m = getModelMetadata(stat.modelKey);
                        const kindTag = stat.videoCount > 0 ? 'Video' : '3D 360°';
                        return (
                          <option key={stat.modelKey} value={stat.modelKey}>
                            {m.displayName} · {kindTag} ({stat.objectCount})
                          </option>
                        );
                      })}
                  </select>
                </div>

                <button
                  type="button"
                  className="btn sm"
                  onClick={() => {
                    setCompareMode(false);
                    setOnlyCommonIds(false);
                  }}
                  title="Thoát so sánh để quay về xem đơn lẻ 1 model"
                >
                  <ArrowLeft size={14} />
                  <span>Quay lại xem đơn</span>
                </button>
              </>
            )}

            {/* Nút chuyển nhanh sang xem 3D ở Task 1 */}
            {currentGroup && first3DOfCurrent && (
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  router.push(
                    `/viewer?id=${encodeURIComponent(currentGroup.id)}&model=${encodeURIComponent(
                      first3DOfCurrent.path,
                    )}&task=3d`,
                  )
                }
              >
                <Box size={13} />
                <span>Xem 3D (Task 1)</span>
              </button>
            )}
          </div>
        </div>

        {/* Khu vực hiển thị 2 cột (mặc định: 32% 2D / 68% Video) hoặc 3 cột (so sánh: 24% 2D / 38% A / 38% B) */}
        <div className={`t2-stage ${compareMode ? 'compare' : 'single'}`}>
          {/* Cột Ảnh gốc 2D — luôn hiện để đối chiếu, hẹp hơn video và giữ Zoom/Pan */}
          <div
            ref={pane2DRef}
            className={`t2-pane-2d ${dragging2D ? 'dragging' : ''}`}
            onDoubleClick={(e) => {
              if ((e.target as HTMLElement).closest('.task2-zoom-controls')) return;
              setZoom2D(1);
              setPan2D({ x: 0, y: 0 });
            }}
            onMouseDown={(e) => {
              if (e.button !== 0 || (e.target as HTMLElement).closest('.task2-zoom-controls')) return;
              drag2DRef.current = {
                active: true,
                startX: e.clientX,
                startY: e.clientY,
                startPanX: pan2D.x,
                startPanY: pan2D.y,
              };
              setDragging2D(true);
              e.preventDefault();
            }}
          >
            <div className="pane-tag">📷 Ảnh gốc 2D</div>
            <div className="task2-zoom-controls">
              <button
                type="button"
                className="btn sm"
                title="Thu nhỏ ảnh"
                onClick={(e) => {
                  e.stopPropagation();
                  updateZoom2D(zoom2D - 0.25);
                }}
              >
                −
              </button>
              <button
                type="button"
                className="btn sm"
                title="Đặt lại 100%"
                onClick={(e) => {
                  e.stopPropagation();
                  setZoom2D(1);
                  setPan2D({ x: 0, y: 0 });
                }}
              >
                {Math.round(zoom2D * 100)}%
              </button>
              <button
                type="button"
                className="btn sm"
                title="Phóng to ảnh"
                onClick={(e) => {
                  e.stopPropagation();
                  updateZoom2D(zoom2D + 0.25);
                }}
              >
                +
              </button>
              {currentGroup?.cover && (
                <button
                  type="button"
                  className="btn sm"
                  title="Mở toàn màn hình (Lightbox)"
                  onClick={(e) => {
                    e.stopPropagation();
                    setLightboxOpen(true);
                  }}
                >
                  <Maximize2 size={11} />
                </button>
              )}
            </div>

            {currentGroup?.cover ? (
              <img
                className="t2-ref-img"
                src={urlOf(currentGroup.cover)}
                alt={currentGroup.id}
                style={{ transform: `translate(${pan2D.x}px, ${pan2D.y}px) scale(${zoom2D})` }}
              />
            ) : (
              <span className="muted">Không có ảnh đối chiếu</span>
            )}
          </div>

          {/* Cột Video / Turntable Model A */}
          <div className="t2-pane-video">
            <div ref={canvasWrapARef} className="canvas-wrap">
              <div className="pane-tag" style={{ borderColor: metaA.accent }}>
                🎬 {compareMode ? 'Model A: ' : ''}
                {metaA.displayName}
                <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                  (
                  {!currentEntryA
                    ? 'Chưa infer'
                    : currentEntryA.kind === 'video'
                      ? 'Video MP4'
                      : '3D Turntable'}
                  )
                </span>
              </div>
              {!currentEntryA && currentGroup && (
                <div className="t2-missing-overlay">
                  <AlertTriangle size={28} color="#fb923c" />
                  <div className="t2-missing-title">
                    {metaA.displayName} chưa có kết quả infer cho ảnh này
                  </div>
                  <p className="t2-missing-desc">
                    {metaA.missingReason ||
                      `Ảnh này chưa có dữ liệu đầu ra từ ${metaA.displayName}.`}
                  </p>
                  {Object.keys(currentGroup.modelsByMethod).length > 0 && (
                    <div className="t2-missing-actions">
                      {Object.keys(currentGroup.modelsByMethod).map((otherKey) => (
                        <button
                          key={otherKey}
                          type="button"
                          className="btn sm"
                          onClick={() => {
                            setModelAKey(otherKey);
                            setAvailabilityFilter('available');
                          }}
                        >
                          Xem trên {getModelMetadata(otherKey).displayName}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}
              {loadingA && <div className="loading-overlay">Đang tải {metaA.displayName}…</div>}
              {errorA && <div className="error-overlay">{errorA}</div>}
            </div>
          </div>

          {/* Cột Video / Turntable Model B (chỉ hiện khi bật So sánh 2 Model) */}
          <div className={`t2-pane-video t2-pane-b ${compareMode ? '' : 'hidden'}`}>
            <div ref={canvasWrapBRef} className="canvas-wrap">
              <div className="pane-tag" style={{ borderColor: metaB?.accent || 'var(--border)' }}>
                🎬 Model B: {metaB?.displayName || activeModelB}
                {currentEntryB ? (
                  <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                    ({currentEntryB.kind === 'video' ? 'Video MP4' : '3D Turntable'})
                  </span>
                ) : (
                  <span className="muted" style={{ fontWeight: 400, marginLeft: 6 }}>
                    (Chưa infer)
                  </span>
                )}
              </div>
              {!currentEntryB && compareMode && (
                <div className="t2-missing-overlay">
                  <AlertTriangle size={24} color="#fb923c" />
                  <div className="t2-missing-title">
                    {metaB?.displayName || activeModelB} chưa có kết quả infer
                  </div>
                  {metaB?.missingReason && (
                    <p className="t2-missing-desc">{metaB.missingReason}</p>
                  )}
                </div>
              )}
              {loadingB && <div className="loading-overlay">Đang tải Model B…</div>}
              {errorB && <div className="error-overlay">{errorB}</div>}
            </div>
          </div>
        </div>

        {/* Thanh điều khiển Timeline 360° + Trước / Tiếp theo */}
        <div className="wb-center-foot">
          <button
            type="button"
            className="btn sm"
            disabled={filteredGroups.length <= 1}
            onClick={() => stepGroup(-1)}
            title="Ảnh trước (PageUp)"
          >
            <ChevronLeft size={14} />
            <span>Trước</span>
          </button>

          <div className="t2-timeline-inline">
            <button
              type="button"
              className="btn sm primary tl-play-btn"
              title="Phát / Dừng quay (Space)"
              onClick={togglePlay}
            >
              {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            </button>

            <input
              ref={sliderRef}
              type="range"
              className="timeline-slider"
              min={0}
              max={360}
              step={1}
              defaultValue={0}
              title="Kéo để tua góc quay 0°–360°"
              onChange={(e) => {
                const deg = Number(e.target.value);
                viewerARef.current?.setAutoRotate(false);
                viewerBRef.current?.setAutoRotate(false);
                setIsPlaying(false);
                viewerARef.current?.setYawDeg(deg);
                viewerBRef.current?.setYawDeg(deg);
                syncTimelineUI(deg);
              }}
            />

            <span
              ref={angleLabelRef}
              className="timeline-angle-badge"
              style={{ minWidth: 34, textAlign: 'right' }}
            >
              0°
            </span>
            <div className="wb-mini-sep" />

            <button
              type="button"
              className="btn sm"
              title="Đổi chiều xoay"
              onClick={() => {
                const vA = viewerARef.current;
                if (!vA) return;
                const nextDir = (vA.spin.dir || 1) * -1;
                vA.setRotateDirection(nextDir);
                viewerBRef.current?.setRotateDirection(nextDir);
              }}
            >
              <RefreshCw size={12} />
              <span>Đổi chiều</span>
            </button>

            <select
              className="btn sm"
              value={tlSpeed}
              title="Tốc độ xoay"
              onChange={(e) => {
                const sp = Number(e.target.value);
                setTlSpeed(sp);
                viewerARef.current?.setRotateSpeed(sp);
                viewerBRef.current?.setRotateSpeed(sp);
              }}
            >
              <option value={4}>15s/vòng</option>
              <option value={6}>10s/vòng</option>
              <option value={12}>5s/vòng</option>
              <option value={20}>3s/vòng</option>
            </select>

            <button
              type="button"
              className="btn sm primary"
              disabled={Boolean(recordingText)}
              onClick={handleExportVideo}
              title="Xuất video xoay 360° của Model A"
            >
              <Video size={13} />
              <span>Xuất video</span>
            </button>

            {recordingText && (
              <span style={{ fontSize: 11.5, color: 'var(--accent)', fontWeight: 600 }}>
                {recordingText}
              </span>
            )}
          </div>

          <button
            type="button"
            className="btn sm primary"
            disabled={filteredGroups.length <= 1}
            onClick={() => stepGroup(1)}
            title="Ảnh tiếp theo (PageDown)"
          >
            <span>Tiếp theo</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </main>

      {/* Lightbox phóng to ảnh gốc khi cần */}
      <Lightbox
        group={lightboxOpen ? currentGroup : null}
        urlOf={urlOf}
        onClose={() => setLightboxOpen(false)}
        onSelectCover={(groupId, entry) => setCoverImage(groupId, entry)}
      />
    </div>
  );
}
