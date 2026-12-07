import { Suspense } from 'react';
import { WorkbenchRouteSwitch } from '@/components/RouteModeSwitch';

export default function GalleryPage() {
  return (
    <Suspense
      fallback={
        <main className="wb-empty-wrap">
          <div className="empty-box">
            <h2>Đang khởi tạo không gian làm việc…</h2>
          </div>
        </main>
      }
    >
      <WorkbenchRouteSwitch />
    </Suspense>
  );
}
