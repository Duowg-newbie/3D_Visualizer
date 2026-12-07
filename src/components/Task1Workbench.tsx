'use client';

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import {
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  Download,
  Film,
  Maximize2,
  PanelLeftClose,
  PanelLeftOpen,
  RotateCcw,
  RotateCw,
  Search,
  Sliders,
  Star,
  Trash2,
  Undo2,
  User,
  X,
} from 'lucide-react';
import { useDataset } from './DatasetProvider';
import { Lightbox } from './Lightbox';
import { getDefaultRotationForModel, getModelMetadata } from '@/lib/models-config';
import {
  QOE_CRITERIA,
  QOE_DEFECT_TAGS,
  computeMos,
  makeQoeKey,
  normalizeEvaluator,
  ratingsToCsv,
  type QoeCriterion,
  type QoeDecision,
  type QoeRating,
} from '@/lib/qoe-config';
import { ThreeViewer } from '@/lib/three-viewer';
import type { AssetEntry, FaceGroup, ModelLoadInfo, ViewerSettings } from '@/lib/types';

const PAGE_SIZE = 30;
const LAST_3D_MODEL_KEY = 'face3d:lastTask1Model';
const QOE_STORAGE_KEY = 'face3d:qoeRatings';
const QOE_EVALUATOR_KEY = 'face3d:qoeEvaluator';

const DEFAULT_SETTINGS: ViewerSettings = {
  shading: 'original',
  wireframe: false,
  doubleSide: true,
  pointSize: 1,
  light: 1,
  bg: '#171a21',
  grid: true,
  axes: false,
  fov: 35,
  autoRotate: false,
  rotateSpeed: 12,
};

type StatusFilter = 'all' | 'unrated' | 'pass' | 'fail';
type RightTab = 'qoe' | 'controls';

interface UndoEntry {
  key: string;
  groupId: string;
  previous: QoeRating | undefined;
}

export function Task1Workbench() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { dataset, loading: datasetLoading, error: datasetError, urlOf, setCoverImage } =
    useDataset();

  const urlModelParam = searchParams.get('model') || searchParams.get('filter') || '';
  const urlIdParam = searchParams.get('id') || '';
  const urlEvaluatorParam = searchParams.get('evaluator') || '';

  // Sidebar & tab layout state
  const [leftOpen, setLeftOpen] = useState(true);
  const [rightTab, setRightTab] = useState<RightTab>('qoe');

  // Filtering & selection state
  const [selectedModel, setSelectedModel] = useState<string>('');
  const [query, setQuery] = useState(searchParams.get('q') || '');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('');
  const [page, setPage] = useState(1);
  const [selectedId, setSelectedId] = useState<string>(urlIdParam);

  // 3D Viewer state
  const [settings, setSettings] = useState<ViewerSettings>(DEFAULT_SETTINGS);
  const [rotationDeg, setRotationDeg] = useState<[number, number, number]>([0, 0, 0]);
  const [infoA, setInfoA] = useState<ModelLoadInfo | null>(null);
  const [loading3D, setLoading3D] = useState(false);
  const [error3D, setError3D] = useState<string | null>(null);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  // QoE ratings state + persistence
  const [evaluator, setEvaluator] = useState<string>('');
  const [evaluatorDraft, setEvaluatorDraft] = useState<string>('');
  const [evaluatorReady, setEvaluatorReady] = useState(false);
  const [evaluatorWarning, setEvaluatorWarning] = useState(false);
  const [ratings, setRatings] = useState<Record<string, QoeRating>>({});
  const [autoAdvance, setAutoAdvance] = useState(true);
  const [noteDraft, setNoteDraft] = useState('');
  const [saveMessage, setSaveMessage] = useState<string>('Sẵn sàng tự lưu');
  const [undoStack, setUndoStack] = useState<UndoEntry[]>([]);

  const [viewerReady, setViewerReady] = useState(false);

  const canvasWrapRef = useRef<HTMLDivElement | null>(null);
  const viewerRef = useRef<ThreeViewer | null>(null);
  const evaluatorInputRef = useRef<HTMLInputElement | null>(null);
  const settingsLoadedRef = useRef(false);

  const datasetReady = Boolean(dataset && !datasetLoading && !datasetError);

  // Đồng bộ ID khi query URL thay đổi
  useEffect(() => {
    if (urlIdParam) setSelectedId(urlIdParam);
  }, [urlIdParam]);

  // Khóa cuộn body ở chế độ Workbench 3 cột trên desktop
  useEffect(() => {
    const shell = document.querySelector('.app-shell');
    shell?.classList.add('viewer-locked');
    return () => {
      shell?.classList.remove('viewer-locked');
    };
  }, []);

  // Khôi phục cài đặt 3D từ localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem('face3d:settings');
      if (raw) setSettings((prev) => ({ ...prev, ...JSON.parse(raw) }));
    } catch {
      // ignore
    } finally {
      settingsLoadedRef.current = true;
    }
  }, []);

  // Khôi phục tên người đánh giá từ URL (?evaluator=...) hoặc localStorage
  useEffect(() => {
    let initial = normalizeEvaluator(urlEvaluatorParam);
    if (!initial) {
      try {
        initial = normalizeEvaluator(localStorage.getItem(QOE_EVALUATOR_KEY));
      } catch {
        // ignore
      }
    } else {
      try {
        localStorage.setItem(QOE_EVALUATOR_KEY, initial);
      } catch {
        // ignore
      }
    }
    setEvaluator(initial);
    setEvaluatorDraft(initial);
    setEvaluatorReady(true);
  }, [urlEvaluatorParam]);

  const commitEvaluator = useCallback((rawName: string): string => {
    const clean = normalizeEvaluator(rawName);
    setEvaluator(clean);
    setEvaluatorDraft(clean);
    setEvaluatorWarning(false);
    try {
      if (clean) localStorage.setItem(QOE_EVALUATOR_KEY, clean);
      else localStorage.removeItem(QOE_EVALUATOR_KEY);
    } catch {
      // ignore
    }
    return clean;
  }, []);

  // Nạp dữ liệu QoE theo từng người đánh giá từ API /api/qoe (Google Sheets hoặc local file, fallback localStorage)
  useEffect(() => {
    if (!evaluatorReady) return;
    let cancelled = false;
    async function loadQoe() {
      let localMap: Record<string, QoeRating> = {};
      try {
        const raw = localStorage.getItem(QOE_STORAGE_KEY);
        if (raw) localMap = JSON.parse(raw);
      } catch {
        // ignore
      }
      if (!evaluator) {
        if (!cancelled) {
          setRatings(localMap);
          setSaveMessage('Nhập tên người đánh giá để đồng bộ điểm');
        }
        return;
      }
      try {
        const res = await fetch(`/api/qoe?evaluator=${encodeURIComponent(evaluator)}`, {
          cache: 'no-cache',
        });
        if (res.ok) {
          const data = await res.json();
          if (!cancelled && data?.ok && data.ratings) {
            const merged = { ...localMap, ...data.ratings };
            setRatings(merged);
            setSaveMessage(
              data.backend === 'google-sheets'
                ? `✓ Đồng bộ Google Sheets (${evaluator})`
                : `✓ Đồng bộ file data/qoe_ratings.json (${evaluator})`,
            );
            try {
              localStorage.setItem(QOE_STORAGE_KEY, JSON.stringify(merged));
            } catch {
              // ignore
            }
            return;
          }
        }
      } catch {
        // fallback localStorage
      }
      if (!cancelled) {
        setRatings(localMap);
        setSaveMessage('Lưu tạm trên trình duyệt (localStorage)');
      }
    }
    loadQoe();
    return () => {
      cancelled = true;
    };
  }, [evaluator, evaluatorReady]);

  // Danh sách các model thực sự có file 3D
  const models3D = useMemo(() => {
    if (!dataset) return [];
    const list = dataset.modelStats
      .filter((s) => s.model3dCount > 0)
      .map((s) => s.modelKey);
    return list.length ? list : dataset.models;
  }, [dataset]);

  // Xác định model 3D mặc định từ URL hoặc localStorage
  useEffect(() => {
    if (!dataset || !models3D.length) return;
    // URL ?model có thể là tên model ("facelift") hoặc đường dẫn file ("data/models/facelift/...")
    let candidate = urlModelParam;
    if (candidate.includes('/')) {
      const parts = candidate.split('/');
      if (parts.length >= 4 && parts[1] === 'models') candidate = parts[2];
    }
    if (candidate && models3D.includes(candidate)) {
      setSelectedModel(candidate);
      try {
        localStorage.setItem(LAST_3D_MODEL_KEY, candidate);
      } catch {
        // ignore
      }
      return;
    }
    setSelectedModel((prev) => {
      if (prev && models3D.includes(prev)) return prev;
      let saved = '';
      try {
        saved = localStorage.getItem(LAST_3D_MODEL_KEY) || '';
      } catch {
        // ignore
      }
      return (saved && models3D.includes(saved) ? saved : models3D[0]) || '';
    });
  }, [dataset, models3D, urlModelParam]);

  const activeModel = useMemo(() => {
    if (selectedModel && models3D.includes(selectedModel)) return selectedModel;
    return models3D[0] || '';
  }, [selectedModel, models3D]);

  // Tất cả các ID có file 3D thuộc model đang chọn
  const modelGroups = useMemo(() => {
    if (!dataset) return [];
    if (!activeModel) return dataset.ids.filter((g) => g.models.length > 0);
    return dataset.ids.filter((g) => g.models.some((m) => m.modelName === activeModel));
  }, [dataset, activeModel]);

  // Thống kê tiến độ QoE của model đang chọn (theo người đánh giá hiện tại)
  const qoeCounts = useMemo(() => {
    let pass = 0;
    let fail = 0;
    let rated = 0;
    for (const g of modelGroups) {
      const r = evaluator ? ratings[makeQoeKey(activeModel, g.id, evaluator)] : undefined;
      if (!r) continue;
      if (r.decision === 'pass') pass++;
      else if (r.decision === 'fail') fail++;
      if (r.decision !== 'unset' || r.mos != null || r.defects.length > 0 || r.note.trim()) {
        rated++;
      }
    }
    return { total: modelGroups.length, rated, unrated: modelGroups.length - rated, pass, fail };
  }, [modelGroups, ratings, activeModel, evaluator]);

  // Nguồn ảnh hiện có trong modelGroups
  const sourcePrefixes = useMemo(() => {
    const map = new Map<string, number>();
    for (const g of modelGroups) {
      const prefix = g.id.includes('__') ? g.id.split('__')[0].toLowerCase() : 'other';
      map.set(prefix, (map.get(prefix) || 0) + 1);
    }
    return [...map.entries()].sort((a, b) => b[1] - a[1]);
  }, [modelGroups]);

  // Danh sách sau khi lọc tìm kiếm / trạng thái QoE / nguồn ảnh
  const filteredGroups = useMemo(() => {
    const q = query.trim().toLowerCase();
    return modelGroups.filter((g) => {
      if (q && !g.id.toLowerCase().includes(q)) return false;
      if (sourceFilter) {
        const prefix = g.id.includes('__') ? g.id.split('__')[0].toLowerCase() : 'other';
        if (prefix !== sourceFilter) return false;
      }
      if (statusFilter !== 'all') {
        const r = evaluator ? ratings[makeQoeKey(activeModel, g.id, evaluator)] : undefined;
        const isRated = Boolean(
          r && (r.decision !== 'unset' || r.mos != null || r.defects.length > 0 || r.note.trim()),
        );
        if (statusFilter === 'unrated' && isRated) return false;
        if (statusFilter === 'pass' && r?.decision !== 'pass') return false;
        if (statusFilter === 'fail' && r?.decision !== 'fail') return false;
      }
      return true;
    });
  }, [modelGroups, query, sourceFilter, statusFilter, ratings, activeModel, evaluator]);

  // Chọn đối tượng hiện tại
  const currentGroup: FaceGroup | null = useMemo(() => {
    if (!filteredGroups.length) {
      if (selectedId) {
        return modelGroups.find((g) => g.id === selectedId) || modelGroups[0] || null;
      }
      return modelGroups[0] || null;
    }
    if (selectedId) {
      const hit = filteredGroups.find((g) => g.id === selectedId);
      if (hit) return hit;
    }
    return filteredGroups[0];
  }, [filteredGroups, modelGroups, selectedId]);

  const currentIndex = useMemo(() => {
    if (!currentGroup) return -1;
    return filteredGroups.findIndex((g) => g.id === currentGroup.id);
  }, [filteredGroups, currentGroup]);

  const currentModelEntry: AssetEntry | null = useMemo(() => {
    if (!currentGroup) return null;
    return (
      currentGroup.models.find((m) => m.modelName === activeModel) || currentGroup.models[0] || null
    );
  }, [currentGroup, activeModel]);

  const totalPages = Math.max(1, Math.ceil(filteredGroups.length / PAGE_SIZE));

  // Tự đồng bộ trang danh sách trái theo ảnh đang xem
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

  const currentQoeKey =
    currentGroup && activeModel && evaluator ? makeQoeKey(activeModel, currentGroup.id, evaluator) : '';
  const currentRating: QoeRating | undefined = currentQoeKey ? ratings[currentQoeKey] : undefined;

  // Đồng bộ ô ghi chú khi đổi ID / Model / Người đánh giá
  useEffect(() => {
    setNoteDraft(currentRating?.note || '');
  }, [currentQoeKey, currentRating?.note]);

  // Hàm lưu QoE lên API (Google Sheets / file local) + localStorage
  const persistRating = useCallback(async (rating: QoeRating) => {
    setRatings((prev) => {
      const next = { ...prev, [rating.key]: rating };
      try {
        localStorage.setItem(QOE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    setSaveMessage('Đang lưu…');
    try {
      const res = await fetch('/api/qoe', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rating }),
      });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        setSaveMessage(
          data?.backend === 'google-sheets'
            ? '✓ Đã lưu lên Google Sheets'
            : '✓ Đã lưu vào data/qoe_ratings.json & .csv',
        );
        return;
      }
    } catch {
      // fallback
    }
    setSaveMessage('✓ Đã lưu tạm trên trình duyệt (localStorage)');
  }, []);

  const deleteRating = useCallback(async (key: string) => {
    setRatings((prev) => {
      const next = { ...prev };
      delete next[key];
      try {
        localStorage.setItem(QOE_STORAGE_KEY, JSON.stringify(next));
      } catch {
        // ignore
      }
      return next;
    });
    setSaveMessage('Đang xóa…');
    try {
      const res = await fetch(`/api/qoe?key=${encodeURIComponent(key)}`, { method: 'DELETE' });
      if (res.ok) {
        const data = await res.json().catch(() => null);
        setSaveMessage(
          data?.backend === 'google-sheets'
            ? '✓ Đã xóa dòng trên Google Sheets'
            : '✓ Đã cập nhật data/qoe_ratings.json',
        );
        return;
      }
    } catch {
      // ignore
    }
    setSaveMessage('✓ Đã xóa đánh giá');
  }, []);

  const stepGroup = useCallback(
    (delta: number) => {
      if (!filteredGroups.length) return;
      const idx = currentIndex >= 0 ? currentIndex : 0;
      const next = filteredGroups[(idx + delta + filteredGroups.length) % filteredGroups.length];
      if (next) setSelectedId(next.id);
    },
    [filteredGroups, currentIndex],
  );

  const ensureEvaluator = useCallback((): string | null => {
    const activeEv = evaluator || commitEvaluator(evaluatorDraft);
    if (activeEv) return activeEv;
    setEvaluatorWarning(true);
    setRightTab('qoe');
    setSaveMessage('⚠ Vui lòng nhập tên người đánh giá trước khi chấm điểm');
    setTimeout(() => evaluatorInputRef.current?.focus(), 30);
    return null;
  }, [evaluator, evaluatorDraft, commitEvaluator]);

  const buildRatingPatch = useCallback(
    (patch: Partial<Pick<QoeRating, 'decision' | 'scores' | 'defects' | 'note'>>): QoeRating | null => {
      if (!currentGroup || !activeModel) return null;
      const activeEv = ensureEvaluator();
      if (!activeEv) return null;
      const key = makeQoeKey(activeModel, currentGroup.id, activeEv);
      const base: QoeRating = ratings[key] || {
        key,
        evaluator: activeEv,
        modelKey: activeModel,
        id: currentGroup.id,
        decision: 'unset',
        scores: {},
        mos: null,
        defects: [],
        note: '',
        updatedAt: new Date().toISOString(),
      };
      const scores = patch.scores !== undefined ? patch.scores : base.scores;
      return {
        ...base,
        ...patch,
        evaluator: activeEv,
        scores,
        mos: computeMos(scores),
        updatedAt: new Date().toISOString(),
      };
    },
    [currentGroup, activeModel, ratings, ensureEvaluator],
  );

  const handleSetScore = (criterionKey: QoeCriterion['key'], value: number) => {
    const curScores = currentRating?.scores || {};
    const nextScores = { ...curScores };
    if (nextScores[criterionKey] === value) delete nextScores[criterionKey];
    else nextScores[criterionKey] = value;
    const updated = buildRatingPatch({ scores: nextScores, note: noteDraft });
    if (updated) persistRating(updated);
  };

  const handleToggleDefect = (tag: string) => {
    const cur = currentRating?.defects || [];
    const next = cur.includes(tag) ? cur.filter((t) => t !== tag) : [...cur, tag];
    const updated = buildRatingPatch({ defects: next, note: noteDraft });
    if (updated) persistRating(updated);
  };

  const handleDecision = useCallback(
    (decision: QoeDecision) => {
      if (!currentGroup || !activeModel) return;
      const updated = buildRatingPatch({ decision, note: noteDraft });
      if (!updated) return;
      const prevRating = ratings[updated.key];

      // Xác định ảnh tiếp theo trước khi state lọc có thể ẩn ảnh vừa chấm
      const nextGroupAfter =
        autoAdvance && filteredGroups.length > 1
          ? filteredGroups[(Math.max(0, currentIndex) + 1) % filteredGroups.length]
          : null;

      setUndoStack((st) => [
        { key: updated.key, groupId: currentGroup.id, previous: prevRating },
        ...st.slice(0, 19),
      ]);
      persistRating(updated);

      if (autoAdvance && nextGroupAfter && nextGroupAfter.id !== currentGroup.id) {
        setSelectedId(nextGroupAfter.id);
      }
    },
    [
      currentGroup,
      activeModel,
      ratings,
      buildRatingPatch,
      noteDraft,
      autoAdvance,
      filteredGroups,
      currentIndex,
      persistRating,
    ],
  );

  const handleUndo = useCallback(() => {
    const top = undoStack[0];
    if (!top) return;
    setUndoStack((st) => st.slice(1));
    setSelectedId(top.groupId);
    if (top.previous) persistRating(top.previous);
    else deleteRating(top.key);
  }, [undoStack, persistRating, deleteRating]);

  const handleExport = (format: 'csv' | 'json') => {
    const scopedRatings: Record<string, QoeRating> = evaluator
      ? Object.fromEntries(
          Object.entries(ratings).filter(
            ([, r]) => normalizeEvaluator(r.evaluator).toLowerCase() === evaluator.toLowerCase(),
          ),
        )
      : ratings;
    const content =
      format === 'csv'
        ? ratingsToCsv(scopedRatings)
        : JSON.stringify({ evaluator: evaluator || 'all', updatedAt: new Date().toISOString(), ratings: scopedRatings }, null, 2);
    const mime = format === 'csv' ? 'text/csv;charset=utf-8' : 'application/json;charset=utf-8';
    const blob = new Blob([content], { type: mime });
    const u = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = u;
    const evSlug = evaluator ? `${evaluator.replace(/[^a-zA-Z0-9_-]+/g, '_')}_` : '';
    a.download = `qoe_ratings_${evSlug}${activeModel || 'all'}.${format}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(u), 8000);
  };

  // Khởi tạo ThreeViewer sau khi DOM canvas sẵn sàng (fix blank canvas khi F5 trực tiếp)
  useEffect(() => {
    if (!datasetReady) return;
    const wrap = canvasWrapRef.current;
    if (!wrap) return;
    const v = new ThreeViewer(wrap);
    viewerRef.current = v;
    setViewerReady(true);
    return () => {
      v.dispose();
      viewerRef.current = null;
      setViewerReady(false);
    };
  }, [datasetReady]);

  // Resize viewer khi đóng/mở sidebar trái
  useEffect(() => {
    const timer = setTimeout(() => viewerRef.current?.resize(), 60);
    return () => clearTimeout(timer);
  }, [leftOpen]);

  const applyViewerSettings = useCallback((v: ThreeViewer, s: ViewerSettings) => {
    v.settings.shading = s.shading;
    v.settings.wireframe = s.wireframe;
    v.settings.doubleSide = s.doubleSide;
    v.settings.pointSize = s.pointSize;
    v.settings.light = s.light;
    v.applySettings();
    v.setBackground(s.bg);
    v.setFov(s.fov);
    v.setGrid(s.grid);
    v.setAxes(s.axes);
    v.setAutoRotate(s.autoRotate);
    v.setRotateSpeed(s.rotateSpeed);
  }, []);

  useEffect(() => {
    const v = viewerRef.current;
    if (v && viewerReady) {
      applyViewerSettings(v, settings);
    }
    if (!settingsLoadedRef.current) return;
    try {
      localStorage.setItem('face3d:settings', JSON.stringify(settings));
    } catch {
      // ignore
    }
  }, [settings, viewerReady, applyViewerSettings]);

  // Nạp file 3D khi đổi đối tượng hoặc đổi Model 3D
  useEffect(() => {
    const v = viewerRef.current;
    if (!viewerReady || !v || !currentGroup || !currentModelEntry) return;

    let cancelled = false;
    setLoading3D(true);
    setError3D(null);
    setInfoA(null);
    const defaultRot = getDefaultRotationForModel(currentModelEntry.modelName);
    setRotationDeg(defaultRot);

    v.load(currentModelEntry, currentGroup.files, defaultRot)
      .then((info) => {
        if (cancelled || !info) return;
        setInfoA(info);
        applyViewerSettings(v, settings);
        v.resize();
      })
      .catch((err) => {
        if (cancelled) return;
        console.error(err);
        setError3D(`Không mở được ${currentModelEntry.name}\n${err?.message || err}`);
      })
      .finally(() => {
        if (!cancelled) setLoading3D(false);
      });

    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [viewerReady, currentGroup?.id, currentModelEntry?.path]);

  const applyRotation = useCallback((next: [number, number, number]) => {
    const norm: [number, number, number] = [
      (((next[0] % 360) + 540) % 360) - 180,
      (((next[1] % 360) + 540) % 360) - 180,
      (((next[2] % 360) + 540) % 360) - 180,
    ];
    setRotationDeg(norm);
    viewerRef.current?.setRotationDeg(norm[0], norm[1], norm[2]);
  }, []);

  const handleScreenshot = () => {
    const v = viewerRef.current;
    if (!v) return;
    const a = document.createElement('a');
    a.href = v.screenshot();
    a.download = `${currentGroup?.id || 'model'}_${activeModel || '3d'}.png`.replace(
      /[\\/:*?"<>|]/g,
      '_',
    );
    a.click();
  };

  // Phím tắt nhanh cho Workbench
  useEffect(() => {
    const VIEW_KEYS: Record<string, string> = {
      '1': 'front',
      '3': 'right',
      '7': 'top',
      '9': 'bottom',
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && lightboxOpen) {
        setLightboxOpen(false);
        return;
      }
      if (lightboxOpen) return;
      const target = e.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT')
      ) {
        return;
      }
      if (e.key === 'ArrowRight' || e.key === 'PageDown') {
        e.preventDefault();
        stepGroup(1);
      } else if (e.key === 'ArrowLeft' || e.key === 'PageUp') {
        e.preventDefault();
        stepGroup(-1);
      } else if (e.key === 'p' || e.key === 'P' || e.key === 'c' || e.key === 'C') {
        handleDecision('pass');
      } else if (e.key === 'x' || e.key === 'X') {
        handleDecision('fail');
      } else if (e.key === 'z' || e.key === 'Z') {
        handleUndo();
      } else if (e.key === 'r' || e.key === 'R') {
        setSettings((s) => ({ ...s, autoRotate: !s.autoRotate }));
      } else if (e.key === 'f' || e.key === 'F') {
        viewerRef.current?.frame('front');
      } else if (VIEW_KEYS[e.key]) {
        viewerRef.current?.frame(VIEW_KEYS[e.key]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen, stepGroup, handleDecision, handleUndo]);

  if (datasetLoading) {
    return (
      <main className="wb-empty-wrap">
        <div className="empty-box">
          <h2>Đang tải không gian làm việc 3D…</h2>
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

  const infoRows: Array<[string, string]> = infoA
    ? ([
        ['File', infoA.file],
        ['Loại', infoA.type],
        infoA.size ? ['Kích thước', infoA.size] : null,
        infoA.vertices ? ['Đỉnh', infoA.vertices.toLocaleString()] : null,
        infoA.faces ? ['Mặt', infoA.faces.toLocaleString()] : null,
        infoA.points ? ['Điểm', infoA.points.toLocaleString()] : null,
        infoA.splats ? ['Splat', infoA.splats.toLocaleString()] : null,
        infoA.mtl ? ['MTL', infoA.mtl] : null,
        infoA.autoTexture ? ['Texture', infoA.autoTexture] : null,
      ].filter(Boolean) as Array<[string, string]>)
    : [];

  const activeModelMeta = getModelMetadata(activeModel);
  const currentDecision: QoeDecision = currentRating?.decision || 'unset';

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
              title="Thu gọn danh sách ảnh"
              onClick={() => setLeftOpen(false)}
            >
              <PanelLeftClose size={15} />
            </button>
          </div>

          <div className="wb-left-controls">
            {/* Chọn 1 Model sinh 3D */}
            <select
              value={activeModel}
              title="Chọn Model sinh 3D"
              onChange={(e) => {
                const next = e.target.value;
                setSelectedModel(next);
                try {
                  localStorage.setItem(LAST_3D_MODEL_KEY, next);
                } catch {
                  // ignore
                }
              }}
            >
              {models3D.map((mKey) => {
                const stat = dataset.modelStats.find((s) => s.modelKey === mKey);
                return (
                  <option key={mKey} value={mKey}>
                    Model 3D: {getModelMetadata(mKey).displayName} ({stat?.model3dCount ?? 0})
                  </option>
                );
              })}
            </select>

            {/* Ô tìm kiếm ID */}
            <div className="wb-search-wrap">
              <Search size={13} className="wb-search-icon" />
              <input
                type="search"
                placeholder="Tìm theo ID ảnh…"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </div>

            {/* Lọc trạng thái QoE 2x2 */}
            <div className="wb-status-grid">
              {(
                [
                  ['unrated', `Chưa chấm (${qoeCounts.unrated})`],
                  ['all', `Tất cả (${qoeCounts.total})`],
                  ['pass', `Đạt (${qoeCounts.pass})`],
                  ['fail', `Lỗi (${qoeCounts.fail})`],
                ] as const
              ).map(([st, label]) => (
                <button
                  key={st}
                  type="button"
                  className={`wb-filter-pill ${statusFilter === st ? 'active' : ''}`}
                  onClick={() => setStatusFilter(st)}
                >
                  {label}
                </button>
              ))}
            </div>

            {/* Lọc nguồn dữ liệu */}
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
          </div>

          {/* Lưới 3 cột ảnh nhỏ */}
          <div className="wb-thumb-scroll">
            {pageGroups.length === 0 ? (
              <div className="wb-no-items">Không có ảnh phù hợp bộ lọc.</div>
            ) : (
              <div className="wb-thumb-grid">
                {pageGroups.map((g, i) => {
                  const globalIdx = (page - 1) * PAGE_SIZE + i + 1;
                  const r = evaluator ? ratings[makeQoeKey(activeModel, g.id, evaluator)] : undefined;
                  const isSelected = currentGroup?.id === g.id;
                  const dotClass =
                    r?.decision === 'pass'
                      ? 'pass'
                      : r?.decision === 'fail'
                        ? 'fail'
                        : r && (r.mos != null || r.defects.length > 0 || r.note.trim())
                          ? 'scored'
                          : 'unset';
                  return (
                    <button
                      key={g.id}
                      type="button"
                      className={`wb-thumb-item ${isSelected ? 'selected' : ''}`}
                      title={g.id}
                      onClick={() => setSelectedId(g.id)}
                    >
                      {g.cover ? (
                        <img src={urlOf(g.cover)} alt={g.id} loading="lazy" />
                      ) : (
                        <span className="noimg">N/A</span>
                      )}
                      <span className="wb-thumb-idx">{globalIdx}</span>
                      <span className={`wb-thumb-dot ${dotClass}`} />
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Phân trang & thanh tiến độ */}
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
              Đã đánh giá: <strong>{qoeCounts.rated}</strong> / {qoeCounts.total} ảnh
            </div>
          </div>
        </aside>
      )}

      {/* ==================== CỘT GIỮA: VISUAL 3D ==================== */}
      <main className="wb-center">
        <div className="wb-center-head">
          <div className="wb-center-head-left">
            {!leftOpen && (
              <button
                type="button"
                className="btn sm"
                title="Mở danh sách ảnh"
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
            <span
              className="wb-model-badge"
              style={{ borderColor: activeModelMeta.accent, color: activeModelMeta.accent }}
            >
              {activeModelMeta.displayName}
            </span>
          </div>

          <div className="wb-center-head-right">
            {currentGroup && currentModelEntry && (
              <button
                type="button"
                className="btn sm"
                onClick={() =>
                  router.push(
                    `/viewer?id=${encodeURIComponent(currentGroup.id)}&model=${encodeURIComponent(
                      currentModelEntry.path,
                    )}&task=video`,
                  )
                }
              >
                <Film size={13} />
                <span>So sánh 360° (Task 2)</span>
              </button>
            )}
          </div>
        </div>

        {/* Khung 3D chính */}
        <div ref={canvasWrapRef} className="wb-canvas-wrap">
          {/* Ảnh gốc nhỏ góc trên trái — bấm để phóng to/di chuyển */}
          {currentGroup?.cover && (
            <button
              type="button"
              className="inset-card"
              title="Nhấp để phóng to và kéo xem rõ ảnh gốc"
              onMouseDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                setLightboxOpen(true);
              }}
            >
              <img src={urlOf(currentGroup.cover)} alt={`Ảnh gốc ${currentGroup.id}`} />
              <span className="inset-caption">
                <Maximize2 size={11} style={{ display: 'inline', marginRight: 4 }} />
                Ảnh gốc · Phóng to
              </span>
            </button>
          )}

          {loading3D && <div className="loading-overlay">Đang tải mô hình 3D…</div>}
          {error3D && <div className="error-overlay">{error3D}</div>}
          <div className="hint">
            Chuột trái: xoay · Phải: di chuyển · Cuộn: zoom · F: canh giữa · R: tự xoay
          </div>
        </div>

        {/* Thanh công cụ 3D mini + điều hướng Trước / Tiếp theo */}
        <div className="wb-center-foot">
          <button
            type="button"
            className="btn sm"
            disabled={filteredGroups.length <= 1}
            onClick={() => stepGroup(-1)}
            title="Ảnh trước (← / PageUp)"
          >
            <ChevronLeft size={14} />
            <span>Trước</span>
          </button>

          <div className="wb-mini-bar" role="toolbar" aria-label="Công cụ 3D nhanh">
            <button
              type="button"
              className="btn sm"
              onClick={() => viewerRef.current?.frame('front')}
              title="Góc chính diện (1 / F)"
            >
              Trước
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => viewerRef.current?.frame('back')}
              title="Góc sau gáy"
            >
              Sau
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => viewerRef.current?.frame('left')}
              title="Góc nghiêng trái"
            >
              Trái
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => viewerRef.current?.frame('right')}
              title="Góc nghiêng phải (3)"
            >
              Phải
            </button>
            <div className="wb-mini-sep" />
            <button
              type="button"
              className={`btn sm ${settings.autoRotate ? 'active' : ''}`}
              onClick={() => setSettings((s) => ({ ...s, autoRotate: !s.autoRotate }))}
              title="Tự xoay 360° (R)"
            >
              <RotateCw size={13} />
              <span>Xoay</span>
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => viewerRef.current?.frame('front')}
              title="Canh giữa khung hình (F)"
            >
              <RotateCcw size={13} />
              <span>Canh giữa</span>
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={handleScreenshot}
              title="Chụp ảnh mô hình 3D (PNG)"
            >
              <Camera size={13} />
              <span>PNG</span>
            </button>
          </div>

          <button
            type="button"
            className="btn sm primary"
            disabled={filteredGroups.length <= 1}
            onClick={() => stepGroup(1)}
            title="Ảnh tiếp theo (→ / PageDown)"
          >
            <span>Tiếp theo</span>
            <ChevronRight size={14} />
          </button>
        </div>
      </main>

      {/* ==================== CỘT PHẢI: 2 TAB (QoE | 3D & THÔNG TIN) ==================== */}
      <aside className="wb-right">
        <div className="wb-right-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'qoe'}
            className={`wb-right-tab ${rightTab === 'qoe' ? 'active' : ''}`}
            onClick={() => setRightTab('qoe')}
          >
            <Star size={14} />
            <span>Đánh giá QoE</span>
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={rightTab === 'controls'}
            className={`wb-right-tab ${rightTab === 'controls' ? 'active' : ''}`}
            onClick={() => setRightTab('controls')}
          >
            <Sliders size={14} />
            <span>3D &amp; Thông tin</span>
          </button>
        </div>

        <div className="wb-right-body">
          {rightTab === 'qoe' ? (
            <div className="qoe-panel">
              {/* Chọn / nhập tên người đánh giá để chấm độc lập */}
              <div className={`qoe-evaluator-box ${evaluatorWarning ? 'warn' : ''}`}>
                <div className="qoe-evaluator-head">
                  <span className="qoe-evaluator-label">
                    <User size={13} />
                    <span>Người đánh giá</span>
                  </span>
                  {evaluator ? (
                    <span className="qoe-evaluator-ok">Độc lập</span>
                  ) : (
                    <span className="qoe-evaluator-req">Bắt buộc</span>
                  )}
                </div>
                <div className="qoe-evaluator-row">
                  <input
                    ref={evaluatorInputRef}
                    type="text"
                    className="qoe-evaluator-input"
                    placeholder="VD: Thầy Hùng, Dương…"
                    value={evaluatorDraft}
                    onChange={(e) => {
                      setEvaluatorDraft(e.target.value);
                      if (evaluatorWarning) setEvaluatorWarning(false);
                    }}
                    onBlur={() => {
                      if (normalizeEvaluator(evaluatorDraft) !== evaluator) {
                        commitEvaluator(evaluatorDraft);
                      }
                    }}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        commitEvaluator(evaluatorDraft);
                        (e.target as HTMLInputElement).blur();
                      }
                    }}
                  />
                  {normalizeEvaluator(evaluatorDraft) !== evaluator && (
                    <button
                      type="button"
                      className="btn sm primary"
                      onClick={() => commitEvaluator(evaluatorDraft)}
                    >
                      Lưu
                    </button>
                  )}
                </div>
                {!evaluator && (
                  <div className="qoe-evaluator-hint">
                    Nhập tên 1 lần để lưu điểm riêng trên Google Sheets, không ghi đè thành viên khác.
                  </div>
                )}
              </div>

              {/* Trạng thái & điểm MOS trung bình */}
              <div className="qoe-summary-row">
                <span className={`qoe-status-badge ${currentDecision}`}>
                  {currentDecision === 'pass'
                    ? '✓ Đạt'
                    : currentDecision === 'fail'
                      ? '✕ Lỗi'
                      : 'Chưa quyết định'}
                </span>
                <span className="qoe-mos-badge">
                  MOS:{' '}
                  <strong>
                    {currentRating?.mos != null ? `${currentRating.mos.toFixed(2)} / 5` : '—'}
                  </strong>
                </span>
              </div>

              {/* Chấm điểm từng tiêu chí (1-5) */}
              <div className="qoe-block">
                <div className="qoe-block-title">Tiêu chí chất lượng (1 – 5)</div>
                {QOE_CRITERIA.map((c) => {
                  const val = currentRating?.scores[c.key];
                  return (
                    <div key={c.key} className="qoe-criterion">
                      <div className="qoe-criterion-head" title={c.hint}>
                        <span>{c.label}</span>
                        <strong>{val ? `${val}/5` : '—'}</strong>
                      </div>
                      <div className="qoe-scale">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <button
                            key={n}
                            type="button"
                            className={`qoe-score-btn ${val === n ? 'selected' : ''}`}
                            onClick={() => handleSetScore(c.key, n)}
                          >
                            {n}
                          </button>
                        ))}
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Chọn nhanh tag lỗi */}
              <div className="qoe-block">
                <div className="qoe-block-title">Gắn nhãn lỗi (nếu có)</div>
                <div className="qoe-tags">
                  {QOE_DEFECT_TAGS.map((tag) => {
                    const active = currentRating?.defects.includes(tag);
                    return (
                      <button
                        key={tag}
                        type="button"
                        className={`qoe-tag ${active ? 'active' : ''}`}
                        onClick={() => handleToggleDefect(tag)}
                      >
                        {tag}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Ghi chú */}
              <div className="qoe-block">
                <div className="qoe-block-title">Ghi chú</div>
                <textarea
                  className="qoe-note"
                  rows={2}
                  placeholder="Nhận xét chi tiết (tự lưu khi rời ô)…"
                  value={noteDraft}
                  onChange={(e) => setNoteDraft(e.target.value)}
                  onBlur={() => {
                    if (noteDraft !== (currentRating?.note || '')) {
                      const updated = buildRatingPatch({ note: noteDraft });
                      if (updated) persistRating(updated);
                    }
                  }}
                />
              </div>

              {/* Nút quyết định Đạt / Lỗi */}
              <div className="qoe-decision-grid">
                <button
                  type="button"
                  className={`qoe-btn-pass ${currentDecision === 'pass' ? 'selected' : ''}`}
                  onClick={() => handleDecision('pass')}
                >
                  <Check size={15} />
                  <span>Đạt</span>
                  <kbd>P</kbd>
                </button>
                <button
                  type="button"
                  className={`qoe-btn-fail ${currentDecision === 'fail' ? 'selected' : ''}`}
                  onClick={() => handleDecision('fail')}
                >
                  <X size={15} />
                  <span>Lỗi</span>
                  <kbd>X</kbd>
                </button>
              </div>

              <label className="check" style={{ fontSize: 12.5 }}>
                <input
                  type="checkbox"
                  checked={autoAdvance}
                  onChange={(e) => setAutoAdvance(e.target.checked)}
                />
                <span>Tự chuyển ảnh sau khi chấm Đạt / Lỗi</span>
              </label>

              <div className="qoe-util-row">
                <button
                  type="button"
                  className="btn sm"
                  style={{ flex: 1 }}
                  disabled={!undoStack.length}
                  onClick={handleUndo}
                  title="Hoàn tác quyết định vừa rồi (Z)"
                >
                  <Undo2 size={13} />
                  <span>Hoàn tác</span>
                </button>
                <button
                  type="button"
                  className="btn sm"
                  disabled={!currentRating}
                  onClick={() => {
                    if (currentQoeKey) deleteRating(currentQoeKey);
                  }}
                  title="Xóa đánh giá của mẫu này"
                >
                  <Trash2 size={13} />
                  <span>Bỏ đánh dấu</span>
                </button>
              </div>

              {/* Lưu trữ & Xuất file */}
              <div className="qoe-export-box">
                <div className="qoe-save-msg">{saveMessage}</div>
                <div className="qoe-util-row">
                  <button
                    type="button"
                    className="btn sm"
                    style={{ flex: 1 }}
                    onClick={() => handleExport('csv')}
                  >
                    <Download size={13} />
                    <span>Xuất CSV</span>
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ flex: 1 }}
                    onClick={() => handleExport('json')}
                  >
                    <Download size={13} />
                    <span>Xuất JSON</span>
                  </button>
                </div>
              </div>
            </div>
          ) : (
            /* TAB 2: ĐIỀU KHIỂN 3D & THÔNG TIN MÔ HÌNH */
            <div className="panel panel-embedded">
              <section>
                <h3>Góc nhìn Camera</h3>
                <div className="view-grid">
                  {(
                    [
                      ['front', 'Trước'],
                      ['back', 'Sau'],
                      ['left', 'Trái'],
                      ['right', 'Phải'],
                      ['top', 'Trên'],
                      ['bottom', 'Dưới'],
                    ] as const
                  ).map(([v, label]) => (
                    <button
                      key={v}
                      type="button"
                      className="btn sm"
                      onClick={() => viewerRef.current?.frame(v)}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                <div className="row" style={{ marginTop: 6 }}>
                  <span className="label">FOV</span>
                  <input
                    type="range"
                    min={10}
                    max={90}
                    value={settings.fov}
                    onChange={(e) => setSettings((s) => ({ ...s, fov: Number(e.target.value) }))}
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.autoRotate}
                    onChange={(e) => setSettings((s) => ({ ...s, autoRotate: e.target.checked }))}
                  />
                  <span>Tự xoay 360°</span>
                </label>
                <div className="row">
                  <span className="label">Tốc độ</span>
                  <input
                    type="range"
                    min={2}
                    max={60}
                    step={1}
                    value={settings.rotateSpeed}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, rotateSpeed: Number(e.target.value) }))
                    }
                  />
                  <span className="muted speed-label">
                    {(60 / settings.rotateSpeed).toFixed(1)} s/vòng
                  </span>
                </div>
              </section>

              <section>
                <h3>Hệ trục / Xoay mô hình</h3>
                <div className="rot-grid">
                  {(['X', 'Y', 'Z'] as const).map((axis, idx) => (
                    <React.Fragment key={axis}>
                      <span className="rot-axis">{axis}</span>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          const next: [number, number, number] = [...rotationDeg];
                          next[idx] -= 90;
                          applyRotation(next);
                        }}
                      >
                        −90°
                      </button>
                      <span className="rot-val">{rotationDeg[idx]}°</span>
                      <button
                        type="button"
                        className="btn sm"
                        onClick={() => {
                          const next: [number, number, number] = [...rotationDeg];
                          next[idx] += 90;
                          applyRotation(next);
                        }}
                      >
                        +90°
                      </button>
                    </React.Fragment>
                  ))}
                </div>
                <div className="row" style={{ marginTop: 4 }}>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ flex: 1 }}
                    onClick={() => applyRotation([-90, 0, 0])}
                  >
                    Z-up → Y-up
                  </button>
                  <button
                    type="button"
                    className="btn sm"
                    style={{ flex: 1 }}
                    onClick={() =>
                      applyRotation(getDefaultRotationForModel(currentModelEntry?.modelName))
                    }
                  >
                    Mặc định
                  </button>
                </div>
              </section>

              <section>
                <h3>Hiển thị</h3>
                <div className="row">
                  <span className="label">Chế độ</span>
                  <select
                    value={settings.shading}
                    onChange={(e) =>
                      setSettings((s) => ({
                        ...s,
                        shading: e.target.value as ViewerSettings['shading'],
                      }))
                    }
                  >
                    <option value="original">Texture / Màu gốc</option>
                    <option value="shaded">Xám (Hình học)</option>
                    <option value="normal">Pháp tuyến (Normal)</option>
                  </select>
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.wireframe}
                    onChange={(e) => setSettings((s) => ({ ...s, wireframe: e.target.checked }))}
                  />
                  <span>Wireframe (Khung lưới)</span>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.doubleSide}
                    onChange={(e) => setSettings((s) => ({ ...s, doubleSide: e.target.checked }))}
                  />
                  <span>Hiện cả 2 mặt</span>
                </label>
                <div className="row">
                  <span className="label">Cỡ điểm</span>
                  <input
                    type="range"
                    min={0.1}
                    max={5}
                    step={0.1}
                    value={settings.pointSize}
                    onChange={(e) =>
                      setSettings((s) => ({ ...s, pointSize: Number(e.target.value) }))
                    }
                  />
                </div>
                <div className="row">
                  <span className="label">Ánh sáng</span>
                  <input
                    type="range"
                    min={0}
                    max={3}
                    step={0.05}
                    value={settings.light}
                    onChange={(e) => setSettings((s) => ({ ...s, light: Number(e.target.value) }))}
                  />
                </div>
              </section>

              <section>
                <h3>Cảnh</h3>
                <div className="row">
                  <span className="label">Màu nền</span>
                  <input
                    type="color"
                    value={settings.bg}
                    onChange={(e) => setSettings((s) => ({ ...s, bg: e.target.value }))}
                  />
                </div>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.grid}
                    onChange={(e) => setSettings((s) => ({ ...s, grid: e.target.checked }))}
                  />
                  <span>Lưới sàn</span>
                </label>
                <label className="check">
                  <input
                    type="checkbox"
                    checked={settings.axes}
                    onChange={(e) => setSettings((s) => ({ ...s, axes: e.target.checked }))}
                  />
                  <span>Trục toạ độ XYZ</span>
                </label>
              </section>

              <section>
                <h3>Thông tin mô hình</h3>
                <div className="info">
                  {infoRows.length > 0 ? (
                    infoRows.map(([k, v]) => (
                      <div key={k}>
                        {k}: <b>{v}</b>
                      </div>
                    ))
                  ) : (
                    <div className="muted">Đang tải thông số…</div>
                  )}
                </div>
              </section>
            </div>
          )}
        </div>
      </aside>

      {/* Lightbox phóng to & di chuyển ảnh gốc */}
      <Lightbox
        group={lightboxOpen ? currentGroup : null}
        urlOf={urlOf}
        onClose={() => setLightboxOpen(false)}
        onSelectCover={(groupId, entry) => setCoverImage(groupId, entry)}
      />
    </div>
  );
}
