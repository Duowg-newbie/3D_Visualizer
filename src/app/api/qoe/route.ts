import { NextRequest, NextResponse } from 'next/server';
import { promises as fs } from 'fs';
import path from 'path';
import { normalizeEvaluator, ratingsToCsv, type QoeRating } from '@/lib/qoe-config';

export const dynamic = 'force-dynamic';

const DATA_DIR = path.join(process.cwd(), 'data');
const JSON_PATH = path.join(DATA_DIR, 'qoe_ratings.json');
const CSV_PATH = path.join(DATA_DIR, 'qoe_ratings.csv');

function getSheetsConfig() {
  const webhookUrl = (process.env.GOOGLE_SHEETS_WEBHOOK_URL || '').trim();
  const secret = (process.env.GOOGLE_SHEETS_SECRET || '').trim();
  return { webhookUrl, secret };
}

function filterByEvaluator(
  ratings: Record<string, QoeRating>,
  evaluator: string,
): Record<string, QoeRating> {
  const target = normalizeEvaluator(evaluator).toLowerCase();
  if (!target) return ratings;
  const out: Record<string, QoeRating> = {};
  for (const [k, r] of Object.entries(ratings)) {
    const ev = normalizeEvaluator(r.evaluator || '').toLowerCase();
    if (ev === target) out[k] = r;
  }
  return out;
}

// ============================================================================
// Backend 1: Google Sheets (via Google Apps Script Web App — dùng trên Vercel)
// ============================================================================

async function fetchSheetsGet(webhookUrl: string, secret: string, evaluator: string) {
  const url = new URL(webhookUrl);
  if (evaluator) url.searchParams.set('evaluator', evaluator);
  if (secret) url.searchParams.set('secret', secret);

  const res = await fetch(url.toString(), {
    method: 'GET',
    redirect: 'follow',
    cache: 'no-store',
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Sheets trả về lỗi HTTP ${res.status}`);
  }
  let parsed: { ok?: boolean; ratings?: Record<string, QoeRating>; error?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      'Google Sheets không trả về JSON hợp lệ (kiểm tra lại quyền Deploy Web App: Anyone / Bất kỳ ai).',
    );
  }
  if (parsed.ok === false) {
    throw new Error(parsed.error || 'Google Sheets từ chối yêu cầu đọc dữ liệu');
  }
  return parsed.ratings || {};
}

async function fetchSheetsPost(
  webhookUrl: string,
  secret: string,
  payload: Record<string, unknown>,
) {
  const res = await fetch(webhookUrl, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    redirect: 'follow',
    cache: 'no-store',
    body: JSON.stringify({
      ...payload,
      ...(secret ? { secret } : {}),
    }),
  });
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`Google Sheets trả về lỗi HTTP ${res.status}`);
  }
  let parsed: { ok?: boolean; count?: number; error?: string };
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error(
      'Google Sheets không trả về JSON hợp lệ (kiểm tra lại quyền Deploy Web App: Anyone / Bất kỳ ai).',
    );
  }
  if (parsed.ok === false) {
    throw new Error(parsed.error || 'Google Sheets từ chối yêu cầu ghi dữ liệu');
  }
  return parsed;
}

// ============================================================================
// Backend 2: Local JSON & CSV (dùng khi chạy cục bộ chưa cấu hình Google Sheets)
// ============================================================================

async function readRatingsFile(): Promise<Record<string, QoeRating>> {
  try {
    const raw = await fs.readFile(JSON_PATH, 'utf-8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed.ratings && typeof parsed.ratings === 'object' ? parsed.ratings : parsed;
    }
    return {};
  } catch {
    return {};
  }
}

async function writeRatingsFiles(ratings: Record<string, QoeRating>): Promise<void> {
  await fs.mkdir(DATA_DIR, { recursive: true });
  const payload = {
    version: 2,
    updatedAt: new Date().toISOString(),
    count: Object.keys(ratings).length,
    ratings,
  };
  await fs.writeFile(JSON_PATH, JSON.stringify(payload, null, 2), 'utf-8');
  await fs.writeFile(CSV_PATH, ratingsToCsv(ratings), 'utf-8');
}

// ============================================================================
// HTTP Route Handlers
// ============================================================================

export async function GET(req: NextRequest) {
  const evaluator = normalizeEvaluator(req.nextUrl.searchParams.get('evaluator'));
  const { webhookUrl, secret } = getSheetsConfig();

  if (webhookUrl) {
    try {
      const ratings = await fetchSheetsGet(webhookUrl, secret, evaluator);
      return NextResponse.json({
        ok: true,
        backend: 'google-sheets',
        ratings,
      });
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          backend: 'google-sheets',
          error: err instanceof Error ? err.message : 'Failed to read Google Sheets',
        },
        { status: 502 },
      );
    }
  }

  try {
    const allRatings = await readRatingsFile();
    const ratings = evaluator ? filterByEvaluator(allRatings, evaluator) : allRatings;
    return NextResponse.json({
      ok: true,
      backend: 'local-file',
      ratings,
      file: 'data/qoe_ratings.json',
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to read QoE ratings' },
      { status: 500 },
    );
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const { webhookUrl, secret } = getSheetsConfig();

    const singleRating: QoeRating | null =
      body?.rating && typeof body.rating === 'object' && body.rating.key
        ? (body.rating as QoeRating)
        : null;
    const batchRatings: Record<string, QoeRating> | null =
      body?.ratings && typeof body.ratings === 'object'
        ? (body.ratings as Record<string, QoeRating>)
        : null;

    if (!singleRating && !batchRatings) {
      return NextResponse.json({ ok: false, error: 'Invalid rating payload' }, { status: 400 });
    }

    if (webhookUrl) {
      const result = await fetchSheetsPost(
        webhookUrl,
        secret,
        singleRating
          ? { action: 'upsert', rating: singleRating }
          : { action: 'upsert_batch', ratings: batchRatings },
      );
      return NextResponse.json({
        ok: true,
        backend: 'google-sheets',
        count: result.count ?? null,
      });
    }

    const ratings = await readRatingsFile();
    if (singleRating) {
      ratings[singleRating.key] = singleRating;
    } else if (batchRatings) {
      Object.assign(ratings, batchRatings);
    }

    try {
      await writeRatingsFiles(ratings);
    } catch (fsErr) {
      return NextResponse.json(
        {
          ok: false,
          backend: 'local-file',
          error:
            'Môi trường không cho ghi file cục bộ. Hãy cấu hình biến môi trường GOOGLE_SHEETS_WEBHOOK_URL trên Vercel.',
          detail: fsErr instanceof Error ? fsErr.message : String(fsErr),
        },
        { status: 503 },
      );
    }

    return NextResponse.json({
      ok: true,
      backend: 'local-file',
      count: Object.keys(ratings).length,
      file: 'data/qoe_ratings.json',
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to save QoE ratings' },
      { status: 500 },
    );
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const key = req.nextUrl.searchParams.get('key');
    if (!key) {
      return NextResponse.json({ ok: false, error: 'Missing key' }, { status: 400 });
    }

    const { webhookUrl, secret } = getSheetsConfig();
    if (webhookUrl) {
      const result = await fetchSheetsPost(webhookUrl, secret, { action: 'delete', key });
      return NextResponse.json({
        ok: true,
        backend: 'google-sheets',
        count: result.count ?? null,
      });
    }

    const ratings = await readRatingsFile();
    delete ratings[key];
    await writeRatingsFiles(ratings);
    return NextResponse.json({
      ok: true,
      backend: 'local-file',
      count: Object.keys(ratings).length,
    });
  } catch (err) {
    return NextResponse.json(
      { ok: false, error: err instanceof Error ? err.message : 'Failed to delete QoE rating' },
      { status: 500 },
    );
  }
}
