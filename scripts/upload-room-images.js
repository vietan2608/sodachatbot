import fs from 'node:fs/promises';
import path from 'node:path';
import 'dotenv/config';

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

async function main() {
  const pageId = process.env.FB_PAGE_ID;
  const accessToken = process.env.FB_PAGE_ACCESS_TOKEN;

  if (!pageId || !accessToken) {
    console.error('Thiếu FB_PAGE_ID hoặc FB_PAGE_ACCESS_TOKEN trong .env');
    process.exit(1);
  }

  const rootDir = path.resolve(process.cwd(), 'room_images');
  const roomFilter = parseRoomFilterArg();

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
    .filter((name) => !roomFilter || name === roomFilter);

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

    for (const file of files) {
      const fullPath = path.join(roomDir, file);
      try {
        const { mediaType, attachmentId } = await uploadReusableMedia(
          pageId,
          accessToken,
          fullPath
        );
        console.log(`  ✔ [${mediaType}] ${file} -> attachment_id: ${attachmentId}`);
        summary[roomId][mediaType].push(attachmentId);
      } catch (err) {
        console.error(`  ✘ ${file} -> ${err.message}`);
      }
    }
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
}

main().catch((err) => {
  console.error('Fatal error:', err);
  process.exit(1);
});
