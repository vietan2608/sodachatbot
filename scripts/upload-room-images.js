import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';
import {
  readTab,
  updateTabRowByIndex,
  appendTabRow,
  SHEET_TABS,
} from '../src/services/sheets.js';
import { isGalleryMediaItem } from '../src/utils/availability.js';

const GRAPH_API_VERSION = 'v27.0';
const IMAGE_EXTENSIONS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.gif']);
const VIDEO_EXTENSIONS = new Set(['.mp4', '.mov', '.m4v', '.webm']);

const MIME_TYPES = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.m4v': 'video/x-m4v',
  '.webm': 'video/webm',
};

function getMediaType(ext) {
  if (IMAGE_EXTENSIONS.has(ext)) return 'image';
  if (VIDEO_EXTENSIONS.has(ext)) return 'video';
  return null;
}

function parseRoomFilterArg() {
  const idx = process.argv.indexOf('--room');
  if (idx !== -1 && process.argv[idx + 1]) {
    return process.argv[idx + 1].trim();
  }
  return null;
}

async function uploadReusableMedia(pageId, accessToken, filePath) {
  const ext = path.extname(filePath).toLowerCase();
  const mediaType = getMediaType(ext);
  if (!mediaType) {
    throw new Error(`Unsupported file extension: ${ext}`);
  }
  const mimeType = MIME_TYPES[ext] || 'application/octet-stream';
  const fileName = path.basename(filePath);
  const fileBuffer = await fs.readFile(filePath);

  const formData = new FormData();
  formData.append(
    'message',
    JSON.stringify({
      attachment: {
        type: mediaType,
        payload: {
          is_reusable: true,
        },
      },
    })
  );
  formData.append('filedata', new Blob([fileBuffer], { type: mimeType }), fileName);

  const url = `https://graph.facebook.com/${GRAPH_API_VERSION}/${encodeURIComponent(
    pageId
  )}/message_attachments?access_token=${encodeURIComponent(accessToken)}`;

  const res = await fetch(url, {
    method: 'POST',
    body: formData,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.attachment_id) {
    const errMsg = data?.error?.message || res.statusText || 'Upload failed';
    throw new Error(`Failed uploading ${fileName}: ${errMsg}`);
  }

  return { mediaType, attachmentId: data.attachment_id };
}

function parseSyncSheetArg() {
  return process.argv.includes('--sync-sheet');
}

function parseForceReuploadArg() {
  return process.argv.includes('--force-reupload');
}

async function computeFileSha256(filePath) {
  const buf = await fs.readFile(filePath);
  return {
    hash: crypto.createHash('sha256').update(buf).digest('hex'),
    buffer: buf,
  };
}

async function loadUploadCache(cachePath) {
  try {
    const raw = await fs.readFile(cachePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

async function saveUploadCache(cachePath, cache) {
  await fs.writeFile(cachePath, JSON.stringify(cache, null, 2), 'utf8');
}

function getDefaultGalleryName(roomId) {
  const upper = String(roomId || '').trim().toUpperCase();
  if (upper === 'PARKING') return 'Chỗ đậu xe ô tô SODA HOUSE';
  if (upper === 'THUE-XE-MAY') return 'Dịch vụ thuê xe máy SODA HOUSE';
  if (upper === 'SAN-THUONG') return 'Sân thượng SODA HOUSE';
  if (upper === 'SAN-VUON') return 'Sân vườn SODA HOUSE';
  if (upper === 'KHU-BBQ') return 'Khu BBQ SODA HOUSE';
  if (upper === 'KHU-CHUNG') return 'Khu vực chung SODA HOUSE';
  return 'Cảnh quan & Sân thượng';
}

function getDefaultGalleryDescription(roomId) {
  const upper = String(roomId || '').trim().toUpperCase();
  if (upper === 'PARKING') {
    return 'Hình ảnh chỗ đậu xe ô tô & hẻm vào SODA HOUSE (không tính là phòng đặt)';
  }
  if (upper === 'THUE-XE-MAY') {
    return 'Hình ảnh xe máy cho thuê (xe số, xe tay ga) tại SODA HOUSE (không tính là phòng đặt)';
  }
  return 'Hình ảnh cảnh quan & sân thượng SODA HOUSE (không tính là phòng đặt)';
}

async function syncUploadedMediaToSheet(summary) {
  const { headers, rows } = await readTab(SHEET_TABS.ROOMS);
  if (headers.length === 0) {
    throw new Error('Tab ROOMS không có dòng tiêu đề.');
  }

  for (const [roomId, ids] of Object.entries(summary)) {
    const hasImages = ids.image.length > 0;
    const hasVideos = ids.video.length > 0;
    if (!hasImages && !hasVideos) continue;

    const existing = rows.find(
      (r) => String(r.room_id || '').trim().toUpperCase() === String(roomId).trim().toUpperCase()
    );

    if (existing) {
      const updated = { ...existing };
      if (hasImages) updated.image_attachment_ids = ids.image.join(',');
      if (hasVideos) updated.video_attachment_ids = ids.video.join(',');
      await updateTabRowByIndex(SHEET_TABS.ROOMS, existing._rowIndex, headers, updated);
      console.log(`  ✔ Đã cập nhật dòng "${existing.room_id}" (hàng ${existing._rowIndex}) trên tab ROOMS.`);
    } else if (isGalleryMediaItem({ room_id: roomId })) {
      const newRow = {
        room_id: roomId,
        room_name: getDefaultGalleryName(roomId),
        max_guests: '0',
        total_units: '0',
        price_weekday: '0',
        price_weekend: '0',
        deposit_pct: '0',
        cleaning_buffer_hrs: '0',
        image_attachment_ids: ids.image.join(','),
        description: getDefaultGalleryDescription(roomId),
        video_attachment_ids: ids.video.join(','),
      };
      await appendTabRow(SHEET_TABS.ROOMS, newRow);
      console.log(`  ✔ Đã tự tạo dòng mới "${roomId}" trên tab ROOMS (total_units=0).`);
    } else {
      console.log(
        `  ⚠ Chưa thấy dòng "${roomId}" trong tab ROOMS. Hãy tự thêm dòng hoặc dán ID thủ công.`
      );
    }
  }
}

async function main() {
  const pageId = process.env.FB_PAGE_ID;
  const accessToken = process.env.FB_PAGE_ACCESS_TOKEN;

  if (!pageId || !accessToken) {
    console.error('Thiếu FB_PAGE_ID hoặc FB_PAGE_ACCESS_TOKEN trong .env');
    process.exit(1);
  }

  const rootDir = path.resolve(process.cwd(), 'room_images');
  const roomFilter = parseRoomFilterArg();
  const shouldSyncSheet = parseSyncSheetArg();
  const forceReupload = parseForceReuploadArg();
  const cachePath = path.join(rootDir, '.upload-cache.json');
  const uploadCache = forceReupload ? {} : await loadUploadCache(cachePath);
  let cacheDirty = false;

  let entries;
  try {
    entries = await fs.readdir(rootDir, { withFileTypes: true });
  } catch (err) {
    console.error(`Không thể đọc thư mục ${rootDir}:`, err.message);
    process.exit(1);
  }

  const roomDirs = entries
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .filter((name) => !roomFilter || name.toUpperCase() === roomFilter.toUpperCase());

  if (roomDirs.length === 0) {
    console.log(
      roomFilter
        ? `Không tìm thấy thư mục room_images/${roomFilter}/`
        : 'Chưa có thư mục con nào trong room_images/<room_id>/'
    );
    return;
  }

  const summary = {};

  for (const roomId of roomDirs) {
    const roomDir = path.join(rootDir, roomId);
    const files = (await fs.readdir(roomDir))
      .filter((f) => getMediaType(path.extname(f).toLowerCase()) !== null)
      .sort();

    if (files.length === 0) {
      console.log(`[${roomId}] Không có file ảnh/video hợp lệ.`);
      continue;
    }

    console.log(`\n=== Uploading room: ${roomId} (${files.length} media) ===`);
    summary[roomId] = { image: [], video: [] };
    const seenHashesInRoom = new Set();

    for (const file of files) {
      const fullPath = path.join(roomDir, file);
      const ext = path.extname(file).toLowerCase();
      const mediaType = getMediaType(ext);
      try {
        const { hash } = await computeFileSha256(fullPath);
        if (seenHashesInRoom.has(hash)) {
          console.log(`  ⚠ Bỏ qua file trùng nội dung: ${file}`);
          continue;
        }
        seenHashesInRoom.add(hash);

        const cacheKey = `${mediaType}:${hash}`;
        if (!forceReupload && uploadCache[cacheKey]) {
          const cachedId = uploadCache[cacheKey];
          console.log(`  ↺ [${mediaType}] ${file} -> dùng lại attachment_id cũ: ${cachedId}`);
          summary[roomId][mediaType].push(cachedId);
          continue;
        }

        const { attachmentId } = await uploadReusableMedia(
          pageId,
          accessToken,
          fullPath
        );
        console.log(`  ✔ [${mediaType}] ${file} -> attachment_id: ${attachmentId}`);
        summary[roomId][mediaType].push(attachmentId);
        uploadCache[cacheKey] = attachmentId;
        cacheDirty = true;
      } catch (err) {
        console.error(`  ✘ ${file} -> ${err.message}`);
      }
    }
  }

  if (cacheDirty) {
    await saveUploadCache(cachePath, uploadCache).catch((err) => {
      console.warn(`Không thể lưu cache upload (${cachePath}):`, err.message);
    });
  }

  console.log('\n=== TỔNG HỢP ĐỂ DÁN VÀO GOOGLE SHEETS (tab ROOMS) ===');
  for (const [roomId, ids] of Object.entries(summary)) {
    console.log(`${roomId}:`);
    if (ids.image.length > 0) {
      console.log(`  image_attachment_ids: ${ids.image.join(',')}`);
    }
    if (ids.video.length > 0) {
      console.log(`  video_attachment_ids: ${ids.video.join(',')}`);
    }
  }

  if (shouldSyncSheet) {
    console.log('\n=== ĐANG ĐỒNG BỘ LÊN GOOGLE SHEETS (tab ROOMS) ===');
    await syncUploadedMediaToSheet(summary);
  } else {
    console.log(
      '\n💡 Mẹo: Thêm cờ --sync-sheet để tự động tạo/cập nhật mã media vào tab ROOMS trên Google Sheets.'
    );
  }
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
