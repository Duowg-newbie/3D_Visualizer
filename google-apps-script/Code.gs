/**
 * Google Apps Script — Backend lưu điểm đánh giá QoE cho 3D Head Visualizer
 *
 * Cách cài đặt (chỉ làm 1 lần):
 * 1. Tạo 1 file Google Sheets mới (VD: "3D_Head_QoE_Ratings").
 * 2. Vào menu: Tiện ích mở rộng (Extensions) -> Apps Script.
 * 3. Xóa code mẫu, dán toàn bộ file này vào -> bấm Lưu (Ctrl+S).
 * 4. Bấm Triển khai (Deploy) -> Tùy chọn triển khai mới (New deployment):
 *    - Loại (Select type): Ứng dụng web (Web app)
 *    - Thực thi với tư cách (Execute as): Tôi (Me)
 *    - Người có quyền truy cập (Who has access): Bất kỳ ai (Anyone)
 * 5. Bấm Triển khai (Deploy) -> Cấp quyền -> Copy URL dạng:
 *    https://script.google.com/macros/s/....../exec
 * 6. Dán URL đó vào biến môi trường GOOGLE_SHEETS_WEBHOOK_URL trên Vercel (và .env.local nếu test ở máy).
 */

const SHEET_NAME = 'QoE_Ratings';
// (Tùy chọn) Điền 1 chuỗi mật khẩu bất kỳ nếu muốn bảo vệ API; nếu điền thì nhớ đặt giống hệt ở biến GOOGLE_SHEETS_SECRET trên Vercel.
const SECRET_TOKEN = '';

const HEADERS = [
  'key',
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

function jsonOutput(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}

function getOrCreateSheet() {
  const ss = SpreadsheetApp.getActiveSpreadsheet();
  let sheet = ss.getSheetByName(SHEET_NAME);
  if (!sheet) {
    sheet = ss.insertSheet(SHEET_NAME);
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(HEADERS);
    sheet.setFrozenRows(1);
    sheet.getRange(1, 1, 1, HEADERS.length).setFontWeight('bold');
  }
  return sheet;
}

function normalizeEval(val) {
  return String(val || '')
    .replace(/::/g, '-')
    .replace(/\s+/g, ' ')
    .trim();
}

function rowToRating(row) {
  const key = String(row[0] || '').trim();
  if (!key) return null;

  const scores = {};
  const idScore = Number(row[6]);
  const geoScore = Number(row[7]);
  const texScore = Number(row[8]);
  const bhScore = Number(row[9]);
  if (idScore >= 1 && idScore <= 5) scores.identity = idScore;
  if (geoScore >= 1 && geoScore <= 5) scores.geometry = geoScore;
  if (texScore >= 1 && texScore <= 5) scores.texture = texScore;
  if (bhScore >= 1 && bhScore <= 5) scores.backHair = bhScore;

  const mosNum = row[5] === '' || row[5] == null ? null : Number(row[5]);
  const defectsRaw = String(row[10] || '').trim();
  const defects = defectsRaw
    ? defectsRaw
        .split(';')
        .map(function (s) {
          return s.trim();
        })
        .filter(Boolean)
    : [];

  return {
    key: key,
    evaluator: String(row[1] || ''),
    modelKey: String(row[2] || ''),
    id: String(row[3] || ''),
    decision: String(row[4] || 'unset'),
    mos: mosNum != null && !isNaN(mosNum) ? mosNum : null,
    scores: scores,
    defects: defects,
    note: String(row[11] || ''),
    updatedAt: String(row[12] || ''),
  };
}

function ratingToRow(r) {
  const scores = r.scores || {};
  const defects = Array.isArray(r.defects) ? r.defects.join('; ') : String(r.defects || '');
  return [
    String(r.key || ''),
    normalizeEval(r.evaluator),
    String(r.modelKey || ''),
    String(r.id || ''),
    String(r.decision || 'unset'),
    r.mos == null ? '' : Number(r.mos),
    scores.identity == null ? '' : Number(scores.identity),
    scores.geometry == null ? '' : Number(scores.geometry),
    scores.texture == null ? '' : Number(scores.texture),
    scores.backHair == null ? '' : Number(scores.backHair),
    defects,
    String(r.note || ''),
    String(r.updatedAt || new Date().toISOString()),
  ];
}

function checkSecret(provided) {
  if (!SECRET_TOKEN) return true;
  return String(provided || '') === SECRET_TOKEN;
}

function doGet(e) {
  try {
    const params = (e && e.parameter) || {};
    if (!checkSecret(params.secret)) {
      return jsonOutput({ ok: false, error: 'Unauthorized secret' });
    }

    const filterEval = normalizeEval(params.evaluator).toLowerCase();
    const sheet = getOrCreateSheet();
    const lastRow = sheet.getLastRow();
    const ratings = {};

    if (lastRow > 1) {
      const values = sheet.getRange(2, 1, lastRow - 1, HEADERS.length).getValues();
      for (let i = 0; i < values.length; i++) {
        const rating = rowToRating(values[i]);
        if (!rating) continue;
        if (filterEval && normalizeEval(rating.evaluator).toLowerCase() !== filterEval) {
          continue;
        }
        ratings[rating.key] = rating;
      }
    }

    return jsonOutput({
      ok: true,
      count: Object.keys(ratings).length,
      ratings: ratings,
    });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err) });
  }
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  lock.waitLock(15000);
  try {
    const raw = (e && e.postData && e.postData.contents) || '{}';
    const body = JSON.parse(raw);

    if (!checkSecret(body.secret)) {
      return jsonOutput({ ok: false, error: 'Unauthorized secret' });
    }

    const sheet = getOrCreateSheet();
    const action = body.action || 'upsert';

    // Lập chỉ mục key -> số dòng (1-based) để cập nhật nhanh, tránh tạo dòng trùng
    const lastRow = sheet.getLastRow();
    const keyToRow = {};
    if (lastRow > 1) {
      const keyCol = sheet.getRange(2, 1, lastRow - 1, 1).getValues();
      for (let i = 0; i < keyCol.length; i++) {
        const k = String(keyCol[i][0] || '').trim();
        if (k) keyToRow[k] = i + 2;
      }
    }

    if (action === 'delete') {
      const targetKey = String(body.key || '').trim();
      if (targetKey && keyToRow[targetKey]) {
        sheet.deleteRow(keyToRow[targetKey]);
      }
      return jsonOutput({ ok: true, count: Math.max(0, sheet.getLastRow() - 1) });
    }

    const items = [];
    if (action === 'upsert_batch' && body.ratings && typeof body.ratings === 'object') {
      const keys = Object.keys(body.ratings);
      for (let i = 0; i < keys.length; i++) {
        const item = body.ratings[keys[i]];
        if (item && item.key) items.push(item);
      }
    } else if (body.rating && body.rating.key) {
      items.push(body.rating);
    } else {
      return jsonOutput({ ok: false, error: 'Invalid rating payload' });
    }

    const rowsToAppend = [];
    for (let i = 0; i < items.length; i++) {
      const r = items[i];
      const rowData = ratingToRow(r);
      const existingRowIdx = keyToRow[r.key];
      if (existingRowIdx) {
        sheet.getRange(existingRowIdx, 1, 1, HEADERS.length).setValues([rowData]);
      } else {
        rowsToAppend.push(rowData);
      }
    }

    if (rowsToAppend.length > 0) {
      const startRow = sheet.getLastRow() + 1;
      sheet.getRange(startRow, 1, rowsToAppend.length, HEADERS.length).setValues(rowsToAppend);
    }

    return jsonOutput({ ok: true, count: Math.max(0, sheet.getLastRow() - 1) });
  } catch (err) {
    return jsonOutput({ ok: false, error: String(err) });
  } finally {
    lock.releaseLock();
  }
}
