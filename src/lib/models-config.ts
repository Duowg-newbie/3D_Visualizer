export interface ModelMetadata {
  key: string;
  displayName: string;
  shortTag: string;
  accent: string;
  representation: string;
  datasetNote: string;
  description: string;
  tasks: string[];
  avgFileSize?: string;
  /** Góc xoay mặc định [rx, ry, rz] (độ) để chuẩn hóa về hệ trục Y-up, +Z chính diện của Three.js */
  defaultRotation?: [number, number, number];
  /** Phân loại lý do còn thiếu ID trên data3: 'running' (đang infer) hoặc 'failed' (không nhận diện được / lỗi infer) */
  missingStatusType?: 'running' | 'failed';
  /** Nhãn ngắn cho các ID chưa chạy được infer */
  missingStatusLabel?: string;
  /** Ghi chú chi tiết giải thích nguyên nhân các ảnh chưa chạy được infer */
  missingReason?: string;
}

/**
 * Ghi chú cấu hình cho từng model AI chạy trên tập dữ liệu data3 (500 ảnh).
 * Trạng thái Hoàn tất / Đang chạy infer / Lỗi nhận diện được tự động tính từ manifest.json so với tổng số ảnh data3.
 */
export const MODELS_CONFIG: Record<string, ModelMetadata> = {
  facelift: {
    key: 'facelift',
    displayName: 'FaceLift',
    shortTag: '3DGS + Video 360°',
    accent: '#4f8cff',
    representation: '3D Gaussian Splatting (.splat) & Turntable (.mp4)',
    datasetNote: 'Tập data3 (500 ảnh đầu vào)',
    description:
      'Tái tạo đầu 360° từ 1 ảnh chân dung đơn góc bằng mô hình khuếch tán đa góc nhìn kết hợp 3D Gaussian Splatting. File .ply (~41 MB) được nén chuẩn .splat (~5.7 MB) kèm video xoay 360° để đối chiếu nhanh.',
    tasks: ['Task 1: 3D Splat', 'Task 2: Video 360°'],
    avgFileSize: '~5.7 MB / .splat',
    defaultRotation: [-90, 0, 0],
  },
  'hq-head-generation': {
    key: 'hq-head-generation',
    displayName: 'HQ-Head Generation',
    shortTag: 'Point Cloud 3D',
    accent: '#34d399',
    representation: '3D Point Cloud có màu (.ply)',
    datasetNote: 'Tập data3 (đang chạy infer bổ sung các ID còn thiếu)',
    description:
      'Sinh mô hình đầu 3D độ phân giải cao dạng đám mây điểm có màu (pc.ply), hỗ trợ xoay 3D tự do, điều chỉnh cỡ điểm, ánh sáng và quay chuẩn hóa 360° song song với các model khác.',
    tasks: ['Task 1: 3D Point Cloud', 'Task 2: So sánh 360°'],
    avgFileSize: '~2.5 MB / .ply',
    missingStatusType: 'running',
    missingStatusLabel: 'Đang infer bổ sung',
    missingReason: 'Các ảnh còn lại trong tập data3 đang được tiếp tục chạy infer và sẽ được đồng bộ sau.',
  },
  'pano-head': {
    key: 'pano-head',
    displayName: 'PanoHead',
    shortTag: 'Video 360°',
    accent: '#f5a524',
    representation: 'Video xoay toàn cảnh 360° (.mp4)',
    datasetNote: 'Tập data3 (một số ảnh không nhận diện được đầu/khuôn mặt)',
    description:
      'Tổng hợp đầu người 360° toàn cảnh (bao gồm góc nghiêng & phía sau đầu) từ ảnh đơn, xuất video H.264 tối ưu web để đánh giá và so sánh song song trên cùng hệ quy chiếu góc quay.',
    tasks: ['Task 2: Video 360°'],
    avgFileSize: '~1.0 MB / .mp4',
    missingStatusType: 'failed',
    missingStatusLabel: 'Không nhận diện được',
    missingReason:
      'Hệ thống tiền xử lý/nhận diện của PanoHead không nhận diện được khuôn mặt ở các ảnh này (đầu quá nghiêng, góc chụp khó hoặc background quá nhiều vật thể) nên tạm thời chưa chạy được infer.',
  },
};

export function getModelMetadata(modelKey: string): ModelMetadata {
  if (MODELS_CONFIG[modelKey]) return MODELS_CONFIG[modelKey];
  return {
    key: modelKey,
    displayName: modelKey
      .split(/[-_]+/)
      .map((w) => (w ? w[0].toUpperCase() + w.slice(1) : ''))
      .join(' '),
    shortTag: 'AI 3D Model',
    accent: '#a78bfa',
    representation: '3D / Video Output',
    datasetNote: 'Tập data3',
    description: `Kết quả tái tạo đầu 3D từ model ${modelKey}.`,
    tasks: ['Task 1 / Task 2'],
  };
}

export function getDefaultRotationForModel(modelKey?: string | null): [number, number, number] {
  if (!modelKey) return [0, 0, 0];
  return MODELS_CONFIG[modelKey]?.defaultRotation ?? [0, 0, 0];
}
