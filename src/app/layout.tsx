import type { Metadata } from 'next';
import { Suspense } from 'react';
import { DatasetProvider } from '@/components/DatasetProvider';
import { Navbar } from '@/components/Navbar';
import './globals.css';

export const metadata: Metadata = {
  title: 'Face 3D Benchmark — Trình xem & Đánh giá Mô hình Đầu 3D',
  description:
    'Hệ thống tổng quan, quản lý dữ liệu và trình xem tương tác đa mô hình tái tạo đầu 3D (FaceLift, HQ-Head Generation, PanoHead).',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="vi" suppressHydrationWarning>
      <body suppressHydrationWarning>
        <DatasetProvider>
          <div className="app-shell">
            <Suspense fallback={<header className="topbar" />}>
              <Navbar />
            </Suspense>
            {children}
          </div>
        </DatasetProvider>
      </body>
    </html>
  );
}
