'use client';

import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { buildDataset, entriesFromDrop, saveCoverOverride } from '@/lib/dataset';
import { fetchStaticManifest } from '@/lib/manifest';
import type { AssetEntry, DatasetState } from '@/lib/types';

interface DatasetContextValue {
  dataset: DatasetState | null;
  loading: boolean;
  error: string | null;
  urlOf: (entry: AssetEntry | null | undefined) => string;
  setCoverImage: (groupId: string, entry: AssetEntry) => void;
  reloadManifest: () => Promise<void>;
}

const DatasetContext = createContext<DatasetContextValue | null>(null);

export function DatasetProvider({ children }: { children: React.ReactNode }) {
  const [dataset, setDataset] = useState<DatasetState | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const blobUrlsRef = useRef<Map<File, string>>(new Map());

  const revokeBlobs = useCallback(() => {
    for (const u of blobUrlsRef.current.values()) URL.revokeObjectURL(u);
    blobUrlsRef.current.clear();
  }, []);

  const urlOf = useCallback((entry: AssetEntry | null | undefined): string => {
    if (!entry) return '';
    if (entry.isServer && entry.serverUrl) return entry.serverUrl;
    if (!entry.file) return '';
    let u = blobUrlsRef.current.get(entry.file);
    if (!u) {
      u = URL.createObjectURL(entry.file);
      blobUrlsRef.current.set(entry.file, u);
    }
    return u;
  }, []);

  const reloadManifest = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const result = await fetchStaticManifest();
      if (!result || !result.entries.length) {
        setError('Không tìm thấy file public/data/manifest.json hoặc danh sách file đang trống.');
        setDataset(null);
      } else {
        revokeBlobs();
        const ds = buildDataset(result.entries, 'auto', {
          baseUrl: result.baseUrl,
          sourceLabel: result.sourceLabel,
        });
        setDataset(ds);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Lỗi tải dữ liệu manifest');
    } finally {
      setLoading(false);
    }
  }, [revokeBlobs]);

  useEffect(() => {
    reloadManifest();
    return () => revokeBlobs();
  }, [reloadManifest, revokeBlobs]);

  // Hỗ trợ kéo thả thư mục local trực tiếp vào bất kỳ trang nào
  useEffect(() => {
    const onDragOver = (e: DragEvent) => e.preventDefault();
    const onDrop = async (e: DragEvent) => {
      e.preventDefault();
      if (!e.dataTransfer) return;
      const entries = await entriesFromDrop(e.dataTransfer);
      if (!entries.length) return;
      revokeBlobs();
      const ds = buildDataset(entries, 'auto', {
        baseUrl: './',
        sourceLabel: 'Local Drag & Drop',
      });
      setDataset(ds);
      setError(null);
    };
    window.addEventListener('dragover', onDragOver);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onDragOver);
      window.removeEventListener('drop', onDrop);
    };
  }, [revokeBlobs]);

  const setCoverImage = useCallback((groupId: string, entry: AssetEntry) => {
    setDataset((prev) => {
      if (!prev) return prev;
      saveCoverOverride(prev.rootName, groupId, entry.path);
      return {
        ...prev,
        ids: prev.ids.map((g) => (g.id === groupId ? { ...g, cover: entry } : g)),
      };
    });
  }, []);

  return (
    <DatasetContext.Provider
      value={{ dataset, loading, error, urlOf, setCoverImage, reloadManifest }}
    >
      {children}
    </DatasetContext.Provider>
  );
}

export function useDataset(): DatasetContextValue {
  const ctx = useContext(DatasetContext);
  if (!ctx) throw new Error('useDataset must be used inside DatasetProvider');
  return ctx;
}
