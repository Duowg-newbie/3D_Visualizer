import { Suspense } from 'react';
import { WorkbenchRouteSwitch } from '@/components/RouteModeSwitch';

export default function ViewerPage() {
  return (
    <Suspense
      fallback={
        <main className="wb-empty-wrap">
          <div className="empty-box">
            <h2>Đang khởi tạo trình xem 3D…</h2>
          </div>
        </main>
      }
    >
      <WorkbenchRouteSwitch />
    </Suspense>
  );
}
