'use client';

import Link from 'next/link';
import {
  Box,
  CheckCircle2,
  Clock,
  Cpu,
  Database,
  Film,
} from 'lucide-react';
import { useDataset } from './DatasetProvider';
import { getModelMetadata } from '@/lib/models-config';

export function HomeOverview() {
  const { dataset, loading, error } = useDataset();

  if (loading) {
    return (
      <main className="home-container">
        <div className="empty-box">
          <h2>Đang tổng hợp số liệu từ manifest…</h2>
        </div>
      </main>
    );
  }

  if (error || !dataset) {
    return (
      <main className="home-container">
        <div className="empty-box">
          <h2>Chưa nạp được dữ liệu</h2>
          <p className="muted">{error || 'Kiểm tra lại file public/data/manifest.json.'}</p>
        </div>
      </main>
    );
  }

  const targetTotal = Math.max(dataset.totalImages, dataset.totalUniqueIds, 1);
  const maxPrefixCount = Math.max(...dataset.sourceBreakdown.map((s) => s.count), 1);

  return (
    <main className="home-container home-compact">
      {/* Header gọn 1 hàng + dải chỉ số nhanh */}
      <section className="home-header-bar">
        <div>
          <h1 className="home-header-title">Tổng quan Mô hình 3D</h1>
          <p className="home-header-sub">
            Tập dữ liệu <code>data3</code> · Nguồn: <strong>{dataset.sourceLabel}</strong>
          </p>
        </div>

        <div className="home-inline-stats" aria-label="Tóm tắt nhanh">
          <span className="inline-stat-pill">
            <Cpu size={14} color="var(--accent)" />
            <strong>{dataset.models.length}</strong> model
          </span>
          <span className="inline-stat-pill">
            <Box size={14} color="var(--green)" />
            <strong>{dataset.total3DObjects.toLocaleString()}</strong> file 3D
          </span>
          <span className="inline-stat-pill">
            <Film size={14} color="var(--amber)" />
            <strong>{dataset.totalVideos.toLocaleString()}</strong> video 360°
          </span>
        </div>
      </section>

      {/* Lưới thẻ Model tinh gọn (sẵn sàng cho 10+ model) */}
      <section>
        <div className="model-cards-grid model-cards-compact">
          {dataset.modelStats.map((stat) => {
            const meta = getModelMetadata(stat.modelKey);
            const remaining = Math.max(0, targetTotal - stat.objectCount);
            const isComplete = remaining === 0;
            const progressPct = Math.min(100, Math.round((stat.objectCount / targetTotal) * 100));
            const has3D = stat.model3dCount > 0;

            return (
              <article key={stat.modelKey} className="model-card">
                <div className="model-card-accent" style={{ background: meta.accent }} />
                <div className="model-card-body model-card-body-compact">
                  <div className="model-card-top">
                    <div>
                      <h2 className="model-card-title">{meta.displayName}</h2>
                      <div className="model-card-key">{stat.modelKey}</div>
                    </div>
                    <span className={`status-pill ${isComplete ? '' : 'pending'}`}>
                      {isComplete ? <CheckCircle2 size={12} /> : <Clock size={12} />}
                      {isComplete ? 'Hoàn tất' : `Thiếu ${remaining}`}
                    </span>
                  </div>

                  {/* Thanh tiến độ */}
                  <div className="progress-block">
                    <div className="progress-head">
                      <span>Tiến độ</span>
                      <strong>
                        {stat.objectCount.toLocaleString()} / {targetTotal.toLocaleString()} (
                        {progressPct}%)
                      </strong>
                    </div>
                    <div className="bar-track">
                      <div
                        className="bar-fill"
                        style={{ width: `${progressPct}%`, background: meta.accent }}
                      />
                    </div>
                  </div>

                  {/* Số lượng 3D / Video & định dạng gọn 1 dòng */}
                  <div className="model-compact-meta">
                    {stat.model3dCount > 0 && (
                      <span className="format-tag">
                        3D: <strong>{stat.model3dCount.toLocaleString()}</strong>
                      </span>
                    )}
                    {stat.videoCount > 0 && (
                      <span className="format-tag">
                        Video: <strong>{stat.videoCount.toLocaleString()}</strong>
                      </span>
                    )}
                    {stat.formats.map((fmt) => (
                      <span key={fmt} className="format-tag muted">
                        .{fmt.toLowerCase()}
                      </span>
                    ))}
                  </div>

                  {/* Nút mở nhanh */}
                  <div className="model-card-actions">
                    {has3D ? (
                      <>
                        <Link
                          href={`/gallery?model=${encodeURIComponent(stat.modelKey)}&task=3d`}
                          className="btn sm primary"
                          style={{ flex: 1 }}
                        >
                          <Box size={13} />
                          <span>Xem 3D</span>
                        </Link>
                        <Link
                          href={`/gallery?model=${encodeURIComponent(stat.modelKey)}&task=video`}
                          className="btn sm"
                        >
                          <Film size={13} />
                          <span>360°</span>
                        </Link>
                      </>
                    ) : (
                      <Link
                        href={`/gallery?model=${encodeURIComponent(stat.modelKey)}&task=video`}
                        className="btn sm primary"
                        style={{ flex: 1 }}
                      >
                        <Film size={13} />
                        <span>Xem Video 360°</span>
                      </Link>
                    )}
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      </section>

      {/* Bảng tổng hợp Benchmark & Phân bố nguồn ảnh */}
      <section className="two-col-grid">
        <div className="panel-card">
          <h3>Bảng tổng hợp Benchmark</h3>
          <div style={{ overflowX: 'auto' }}>
            <table className="bench-table">
              <thead>
                <tr>
                  <th>Model</th>
                  <th>Tiến độ</th>
                  <th>3D Objects</th>
                  <th>Video 360°</th>
                  <th>Định dạng</th>
                  <th>Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {dataset.modelStats.map((stat) => {
                  const meta = getModelMetadata(stat.modelKey);
                  const remaining = Math.max(0, targetTotal - stat.objectCount);
                  const pct = Math.min(100, Math.round((stat.objectCount / targetTotal) * 100));
                  return (
                    <tr key={stat.modelKey}>
                      <td>
                        <strong style={{ color: meta.accent }}>{meta.displayName}</strong>
                        <div className="muted" style={{ fontSize: 11.5 }}>
                          {stat.modelKey}
                        </div>
                      </td>
                      <td>
                        <strong>
                          {stat.objectCount}/{targetTotal}
                        </strong>{' '}
                        <span className="muted">({pct}%)</span>
                      </td>
                      <td>{stat.model3dCount.toLocaleString()}</td>
                      <td>{stat.videoCount.toLocaleString()}</td>
                      <td>{stat.formats.map((f) => `.${f.toLowerCase()}`).join(', ')}</td>
                      <td>
                        {remaining === 0 ? (
                          <span style={{ color: 'var(--green)', fontWeight: 600 }}>Hoàn tất</span>
                        ) : (
                          <span style={{ color: 'var(--amber)', fontWeight: 600 }}>
                            Đang infer (còn {remaining})
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel-card">
          <h3 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <Database size={16} color="var(--accent)" />
            <span>Phân bố nguồn ảnh trong data3</span>
          </h3>
          {dataset.sourceBreakdown.map((src) => (
            <div key={src.prefix} className="bar-row">
              <div className="bar-row-head">
                <span>{src.label}</span>
                <strong>
                  {src.count.toLocaleString()} ID (
                  {Math.round((src.count / Math.max(dataset.totalUniqueIds, 1)) * 100)}%)
                </strong>
              </div>
              <div className="bar-track">
                <div
                  className="bar-fill"
                  style={{ width: `${(src.count / maxPrefixCount) * 100}%` }}
                />
              </div>
            </div>
          ))}
        </div>
      </section>
    </main>
  );
}
