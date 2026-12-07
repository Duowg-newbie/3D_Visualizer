'use client';

import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import { Box, Film, Home, Layers } from 'lucide-react';
import { useDataset } from './DatasetProvider';

export function Navbar() {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { dataset, loading } = useDataset();

  const currentTask = searchParams.get('task') === 'video' ? 'video' : '3d';
  const isHome = pathname === '/';
  const isGallery = pathname === '/gallery';
  const isViewer = pathname === '/viewer';

  return (
    <header className="topbar">
      <Link href="/" className="brand-link">
        <span className="brand-badge">
          <Layers size={17} />
        </span>
        <span>Face 3D Benchmark</span>
      </Link>

      <nav className="nav-pills" aria-label="Điều hướng chính">
        <Link href="/" className={`nav-pill ${isHome ? 'active' : ''}`}>
          <Home size={14} />
          <span>Trang chủ</span>
        </Link>
        <Link
          href="/gallery?task=3d"
          className={`nav-pill ${(isGallery || isViewer) && currentTask === '3d' ? 'active' : ''}`}
        >
          <Box size={14} />
          <span>Task 1: Mô hình 3D</span>
        </Link>
        <Link
          href="/gallery?task=video"
          className={`nav-pill ${(isGallery || isViewer) && currentTask === 'video' ? 'active' : ''}`}
        >
          <Film size={14} />
          <span>Task 2: Video 360°</span>
        </Link>
      </nav>

      <div className="nav-status" title={dataset?.sourceLabel || 'Đang tải dữ liệu'}>
        <span className="status-dot" />
        {loading ? (
          <span>Đang tải manifest…</span>
        ) : dataset ? (
          <span>
            {dataset.models.length} models · {dataset.total3DObjects.toLocaleString()} 3D ·{' '}
            {dataset.totalVideos.toLocaleString()} video
          </span>
        ) : (
          <span>Chưa có dữ liệu</span>
        )}
      </div>
    </header>
  );
}
