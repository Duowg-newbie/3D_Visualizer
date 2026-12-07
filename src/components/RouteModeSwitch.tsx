'use client';

import { useSearchParams } from 'next/navigation';
import { Task1Workbench } from './Task1Workbench';
import { Task2Workbench } from './Task2Workbench';

export function WorkbenchRouteSwitch() {
  const searchParams = useSearchParams();
  const task = searchParams.get('task') === 'video' ? 'video' : '3d';
  if (task === 'video') return <Task2Workbench />;
  return <Task1Workbench />;
}
