'use client';

import React, { useEffect, useRef, useState } from 'react';
import type { AssetEntry, FaceGroup } from '@/lib/types';

interface LightboxProps {
  group: FaceGroup | null;
  urlOf: (entry: AssetEntry | null | undefined) => string;
  onClose: () => void;
  onSelectCover: (groupId: string, entry: AssetEntry) => void;
}

export function Lightbox({ group, urlOf, onClose, onSelectCover }: LightboxProps) {
  const [activeImg, setActiveImg] = useState<AssetEntry | null>(null);
  const [zoom, setZoom] = useState(1);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef({ active: false, startX: 0, startY: 0, startPanX: 0, startPanY: 0 });
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;

  useEffect(() => {
    if (!group) return;
    setActiveImg(group.cover || group.coverImages[0] || null);
    setZoom(1);
    setPan({ x: 0, y: 0 });
  }, [group]);

  useEffect(() => {
    if (!group) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [group, onClose]);

  useEffect(() => {
    const onMove = (e: MouseEvent) => {
      if (!dragRef.current.active) return;
      setPan({
        x: dragRef.current.startPanX + (e.clientX - dragRef.current.startX),
        y: dragRef.current.startPanY + (e.clientY - dragRef.current.startY),
      });
    };
    const onUp = () => {
      if (!dragRef.current.active) return;
      dragRef.current.active = false;
      setDragging(false);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
  }, []);

  const updateZoom = (nextZoom: number, pivotX?: number, pivotY?: number) => {
    const prevZoom = zoomRef.current;
    const clamped = Math.min(5, Math.max(0.25, nextZoom));
    if (pivotX !== undefined && pivotY !== undefined && clamped !== prevZoom) {
      const scale = clamped / prevZoom;
      setPan((prev) => ({
        x: pivotX + (prev.x - pivotX) * scale,
        y: pivotY + (prev.y - pivotY) * scale,
      }));
    }
    if (clamped === 1) setPan({ x: 0, y: 0 });
    zoomRef.current = clamped;
    setZoom(clamped);
  };

  useEffect(() => {
    const vp = viewportRef.current;
    if (!group || !vp) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = vp.getBoundingClientRect();
      const pivotX = e.clientX - rect.left - rect.width / 2;
      const pivotY = e.clientY - rect.top - rect.height / 2;
      updateZoom(zoomRef.current * (e.deltaY < 0 ? 1.12 : 1 / 1.12), pivotX, pivotY);
    };
    vp.addEventListener('wheel', onWheel, { passive: false });
    return () => vp.removeEventListener('wheel', onWheel);
  }, [group]);

  if (!group) return null;

  const handleMouseDown = (e: React.MouseEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    dragRef.current = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      startPanX: pan.x,
      startPanY: pan.y,
    };
    setDragging(true);
    e.preventDefault();
  };

  return (
    <div
      className="lightbox"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="lightbox-inner">
        <div className="lightbox-head">
          <strong>{group.id}</strong>
          <span className="muted" style={{ fontSize: 12 }}>
            Cuộn chuột để phóng to/thu nhỏ, kéo rê để di chuyển ảnh
          </span>
          <div className="lb-zoom-controls">
            <button
              type="button"
              className="btn sm"
              onClick={() => updateZoom(zoom - 0.25)}
              title="Thu nhỏ"
            >
              −
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setPan({ x: 0, y: 0 });
                setZoom(1);
              }}
              title="Đặt lại 100%"
            >
              100%
            </button>
            <button
              type="button"
              className="btn sm"
              onClick={() => updateZoom(zoom + 0.25)}
              title="Phóng to"
            >
              +
            </button>
            <span className="muted" style={{ minWidth: 42, textAlign: 'right', fontSize: 12 }}>
              {Math.round(zoom * 100)}%
            </span>
          </div>
          <button type="button" className="btn sm" onClick={onClose}>
            Đóng
          </button>
        </div>

        <div
          ref={viewportRef}
          className={`lb-image-viewport ${dragging ? 'dragging' : ''}`}
          onMouseDown={handleMouseDown}
        >
          {activeImg && (
            <img
              className="lb-main"
              src={urlOf(activeImg)}
              alt={group.id}
              style={{ transform: `translate(${pan.x}px, ${pan.y}px) scale(${zoom})` }}
            />
          )}
        </div>

        {group.coverImages.length > 0 && (
          <div className="lb-thumbs">
            {group.coverImages.map((im) => {
              const isCover = im.path === group.cover?.path;
              return (
                <figure
                  key={im.path}
                  className={isCover ? 'cover' : ''}
                  title={im.path}
                  onMouseEnter={() => {
                    setActiveImg(im);
                    setPan({ x: 0, y: 0 });
                    setZoom(1);
                  }}
                  onClick={() => {
                    onSelectCover(group.id, im);
                    setActiveImg(im);
                    setPan({ x: 0, y: 0 });
                    setZoom(1);
                  }}
                >
                  <img loading="lazy" src={urlOf(im)} alt={im.name} />
                  <figcaption>{im.name}</figcaption>
                </figure>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
