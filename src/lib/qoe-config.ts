export interface QoeCriterion {
  key: 'identity' | 'geometry' | 'texture' | 'backHair';
  label: string;
  hint: string;
}

export type QoeDecision = 'pass' | 'fail' | 'unset';

export interface QoeRating {
  /** Khóa duy nhất dạng "<evaluator>::<modelKey>::<id>" (hoặc "<modelKey>::<id>" ở dữ liệu cũ) */
  key: string;
  /** Tên / mã người đánh giá (để nhiều thành viên chấm độc lập không ghi đè nhau) */
  evaluator?: string;
  modelKey: string;
  id: string;
  decision: QoeDecision;
  scores: Partial<Record<QoeCriterion['key'], number>>;
  mos: number | null;
  defects: string[];
  note: string;
  updatedAt: string;
}

/**
 * Danh sách tiêu chí QoE tạm thời (sau này nhóm thống nhất tiêu chí mới chỉ cần sửa tại file này).
 */
export const QOE_CRITERIA: QoeCriterion[] = [
  {
    key: 'identity',
    label: 'Độ giống ảnh gốc (Identity)',
    hint: 'Khuôn mặt 3D có giữ đúng nhận dạng người trong ảnh 2D không',
  },
  {
    key: 'geometry',
    label: 'Chất lượng hình học 3D',
    hint: 'Khối mũi, mắt, miệng, cằm, tai có tự nhiên và không bị bẹt/lõm',
  },
  {
    key: 'texture',
    label: 'Màu sắc & Texture',
    hint: 'Độ sắc nét da mặt, màu sắc đồng nhất, ít nhiễu loang',
  },
  {
    key: 'backHair',
    label: 'Góc nghiêng, sau gáy & Tóc',
    hint: 'Tính nhất quán 360° khi xoay sang 2 bên và phía sau đầu',
  },
];

export const QOE_DEFECT_TAGS: string[] = [
  'Méo mặt',
  'Bẹt đầu / Lõm',
  'Mờ texture',
  'Lỗi tóc / Gáy',
  'Nhiễu / Splat bay',
  'Lệch màu da',
  'Lỗi tai / Cổ',
];

export function normalizeEvaluator(name?: string | null): string {
  if (!name) return '';
  return name.replace(/::/g, '-').replace(/\s+/g, ' ').trim();
}

export function makeQoeKey(modelKey: string, id: string, evaluator?: string): string {
  const ev = normalizeEvaluator(evaluator);
  return ev ? `${ev}::${modelKey}::${id}` : `${modelKey}::${id}`;
}

export function computeMos(scores: Partial<Record<QoeCriterion['key'], number>>): number | null {
  const vals = Object.values(scores).filter(
    (v): v is number => typeof v === 'number' && v >= 1 && v <= 5,
  );
  if (!vals.length) return null;
  const avg = vals.reduce((a, b) => a + b, 0) / vals.length;
  return Math.round(avg * 100) / 100;
}

export function ratingsToCsv(ratings: Record<string, QoeRating>): string {
  const headers = [
    'evaluator',
    'model',
    'id',
    'decision',
    'mos',
    'identity',
    'geometry',
    'texture',
    'back_hair',
    'defects',
    'note',
    'updated_at',
  ];
  const esc = (v: unknown) => {
    const s = v == null ? '' : String(v);
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
    return s;
  };
  const rows = Object.values(ratings).sort((a, b) => a.key.localeCompare(b.key));
  const lines = [headers.join(',')];
  for (const r of rows) {
    lines.push(
      [
        r.evaluator || '',
        r.modelKey,
        r.id,
        r.decision,
        r.mos ?? '',
        r.scores.identity ?? '',
        r.scores.geometry ?? '',
        r.scores.texture ?? '',
        r.scores.backHair ?? '',
        r.defects.join('; '),
        r.note,
        r.updatedAt,
      ]
        .map(esc)
        .join(','),
    );
  }
  // Thêm UTF-8 BOM để mở trực tiếp trên Excel không lỗi font tiếng Việt
  return '\uFEFF' + lines.join('\r\n');
}
