#!/usr/bin/env node
/**
 * CLI outreach Tầng 2 (chủ động nhắn tin riêng khi có bình luận hỏi giá/chốt phòng).
 * Hoạt động độc lập kể cả khi server.js chưa bật.
 *
 * An toàn mặc định: LUÔN dry-run; CHỈ gửi thật khi truyền `--confirm-live` (và không có `--dry-run`).
 */

import 'dotenv/config';
import { sendPrivateReplyByCommentId } from '../src/services/messenger.js';

const DEFAULT_OUTREACH_MESSAGE =
  'Dạ chào bạn 🤍 Tụi mình là SODA HOUSE Đà Lạt, thấy bạn đang quan tâm phòng/giá từ bài viết nên tụi mình chủ động nhắn tin hỗ trợ liền ạ. Bạn cho tụi mình xin ngày nhận - trả phòng và số lượng người để tụi mình kiểm tra phòng trống & báo giá chính xác ngay cho bạn nhé (hoặc gọi/Zalo quản lý 0583324447 ạ)!';

const TIKTOK_REPLY_SUGGESTION =
  'Dạ để tụi mình kiểm tra phòng trống và báo giá chính xác theo ngày đi, bạn gọi/nhắn Zalo hotline quản lý 0583324447 hoặc nhắn tin qua Fanpage Facebook (Soda House Đà Lạt) / Instagram @sodahouse_dalat giúp tụi mình nha 🤍';

const THREADS_REPLY_SUGGESTION =
  'Dạ để tụi mình báo giá chính xác theo ngày đi và kiểm tra phòng trống ngay, bạn nhắn tin qua Facebook Messenger (Soda House Đà Lạt) / Instagram @sodahouse_dalat (chatbot tụi mình trực 24/7) hoặc gọi/Zalo quản lý 0583324447 nha 🤍';

function parseArgs(argv) {
  const args = {
    platform: '',
    commentId: '',
    igUserId: '',
    authorName: '',
    postUrl: '',
    message: '',
    dryRun: false,
    confirmLive: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    const next = () => {
      i += 1;
      return argv[i] ?? '';
    };
    switch (token) {
      case '--platform':
        args.platform = next().trim().toLowerCase();
        break;
      case '--comment-id':
        args.commentId = next().trim();
        break;
      case '--ig-user-id':
        args.igUserId = next().trim();
        break;
      case '--author-name':
        args.authorName = next().trim();
        break;
      case '--post-url':
        args.postUrl = next().trim();
        break;
      case '--message':
        args.message = next().trim();
        break;
      case '--dry-run':
        args.dryRun = true;
        break;
      case '--confirm-live':
        args.confirmLive = true;
        break;
      default:
        throw new Error(`Unknown argument: ${token}`);
    }
  }
  return args;
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(JSON.stringify({ ok: false, error: err.message }));
    process.exit(1);
  }

  const { platform, commentId, igUserId } = args;
  if (!['facebook', 'instagram', 'threads', 'tiktok'].includes(platform)) {
    console.error(
      JSON.stringify({
        ok: false,
        error: 'Invalid --platform (expected facebook|instagram|threads|tiktok)',
      })
    );
    process.exit(1);
  }

  if (platform === 'tiktok') {
    console.log(
      JSON.stringify(
        {
          ok: false,
          proactive_dm_allowed: false,
          reason: 'TIKTOK_HOTLINE_ONLY',
          platform,
          public_reply_suggestion: TIKTOK_REPLY_SUGGESTION,
        },
        null,
        2
      )
    );
    return;
  }

  if (platform === 'threads') {
    console.log(
      JSON.stringify(
        {
          ok: false,
          supported: false,
          reason: 'THREADS_DM_API_UNSUPPORTED',
          platform,
          public_reply_suggestion: THREADS_REPLY_SUGGESTION,
        },
        null,
        2
      )
    );
    return;
  }

  if (!commentId) {
    console.error(JSON.stringify({ ok: false, error: 'Missing required --comment-id' }));
    process.exit(1);
  }

  const messageText = args.message || DEFAULT_OUTREACH_MESSAGE;
  const isLive = args.confirmLive && !args.dryRun;
  const targetId =
    platform === 'instagram'
      ? igUserId || String(process.env.IG_USER_ID || '17841444851604259').trim()
      : String(process.env.FB_PAGE_ID || '').trim();

  if (!isLive) {
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'dry_run',
          platform,
          comment_id: commentId,
          target_id_set: Boolean(targetId),
          message_preview: messageText,
          note: 'Chế độ xem trước — chưa gửi tin nhắn thật. Chỉ thêm --confirm-live khi chủ nhà đã duyệt.',
        },
        null,
        2
      )
    );
    return;
  }

  try {
    const result = await sendPrivateReplyByCommentId({
      platform,
      commentId,
      text: messageText,
      igUserId,
    });
    console.log(
      JSON.stringify(
        {
          ok: true,
          mode: 'live',
          platform,
          comment_id: commentId,
          result,
        },
        null,
        2
      )
    );
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        mode: 'live',
        platform,
        comment_id: commentId,
        error: String(err?.message || err),
      })
    );
    process.exit(1);
  }
}

main();
