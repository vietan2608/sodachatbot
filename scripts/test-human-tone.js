import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import {
  createHomestaySandbox,
  DEFAULT_NOW_VN,
} from '../tests/helpers/sandbox.js';
import {
  handleIncomingCustomerMessage,
  setMessageDebounceMs,
  resetMessageDebounceMs,
  setReceiptClassifier,
  resetReceiptClassifier,
} from '../src/services/ai.js';
import {
  setTypingSimulationEnabled,
} from '../src/services/messenger.js';

const BANNED_PHRASES = [
  'vui lòng cung cấp',
  'khả dụng',
  'không khả dụng',
  'tôi có thể giúp gì',
  'cảm ơn bạn đã liên hệ với chúng tôi',
  'tuyệt vời!',
  'đó là một câu hỏi rất hay',
  'dựa trên dữ liệu hệ thống',
  'theo kiểm tra',
  'xin lưu ý rằng',
  'các hạng phòng hiện sẵn sàng',
];

function evaluateTurnTone(bubbles = [], { maxQuestions = 2, maxBubbleChars = 480 } = {}) {
  const issues = [];
  if (bubbles.length === 0) {
    issues.push('Bot không gửi bất kỳ bong bóng phản hồi nào');
    return { pass: false, issues };
  }
  if (bubbles.length > 2) {
    issues.push(`Vượt quá 2 bong bóng chat (${bubbles.length})`);
  }

  let totalQuestions = 0;
  for (let i = 0; i < bubbles.length; i += 1) {
    const b = String(bubbles[i] || '');
    const lower = b.toLowerCase();

    if (/\*\*|###|`|(?:\|\|\s*SPLIT\s*\|\|)/i.test(b)) {
      issues.push(`Bong bóng ${i + 1} còn sót ký tự Markdown/SPLIT`);
    }
    for (const phrase of BANNED_PHRASES) {
      if (lower.includes(phrase)) {
        issues.push(`Bong bóng ${i + 1} chứa cụm từ cấm: "${phrase}"`);
      }
    }
    if (b.length > maxBubbleChars) {
      issues.push(`Bong bóng ${i + 1} hơi dài (${b.length} ký tự > ${maxBubbleChars})`);
    }
    totalQuestions += (b.match(/\?/g) || []).length;
  }

  if (totalQuestions > maxQuestions) {
    issues.push(`Hỏi quá nhiều câu trong 1 lượt (${totalQuestions} dấu ? > ${maxQuestions})`);
  }

  return { pass: issues.length === 0, issues };
}

function formatTimeline(messengerLog, psid) {
  return messengerLog
    .filter((e) => {
      if (e.type === 'upload_image') return !psid || String(e.psid) === String(psid);
      if (e.type === 'api') return !psid || String(e.payload?.recipient?.id) === String(psid);
      return false;
    })
    .map((e) => {
      if (e.type === 'upload_image') return `[UPLOAD_IMAGE: ${e.filename}]`;
      if (e.payload?.sender_action) return `[ACTION: ${e.payload.sender_action}]`;
      if (e.payload?.message?.text) return `[TEXT]: ${e.payload.message.text}`;
      if (e.payload?.message?.attachment) return `[ATTACHMENT: ${e.payload.message.attachment.type}]`;
      return `[EVENT]`;
    });
}

const SCENARIOS = [
  {
    id: 'T1_SHORT_QUERY',
    title: 'Khách nhắn rời rạc cộc lốc ("Shop ơi" -> "Cuối tuần còn phòng ko, giá sao shop")',
    async run() {
      const sb = createHomestaySandbox({ now: DEFAULT_NOW_VN });
      setMessageDebounceMs(150);
      setTypingSimulationEnabled(false);
      try {
        const psid = 'tone_t1';
        const p1 = handleIncomingCustomerMessage({ psid, text: 'Shop ơi' });
        await new Promise((r) => setTimeout(r, 30));
        const p2 = handleIncomingCustomerMessage({ psid, text: 'Cuối tuần còn phòng ko, giá sao shop' });
        await Promise.all([p1, p2]);

        const bubbles = sb.getMessengerTexts(psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 420 });
        return {
          userTurns: ['Shop ơi', 'Cuối tuần còn phòng ko, giá sao shop'],
          bubbles,
          timeline: formatTimeline(sb.messengerLog, psid),
          ...evalRes,
        };
      } finally {
        sb.teardown();
      }
    },
  },
  {
    id: 'T2_WEEKEND_QUOTE',
    title: 'Báo còn phòng + báo giá 2 đêm cuối tuần (25-27/12, xưng "mình")',
    async run() {
      const sb = createHomestaySandbox({ now: DEFAULT_NOW_VN });
      setMessageDebounceMs(0);
      setTypingSimulationEnabled(false);
      try {
        const psid = 'tone_t2';
        const msg = 'Cuối tuần này 25-27/12 mình đi 2 người thì còn phòng nào ạ?';
        await handleIncomingCustomerMessage({ psid, text: msg });
        const bubbles = sb.getMessengerTexts(psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 460 });
        return {
          userTurns: [msg],
          bubbles,
          timeline: formatTimeline(sb.messengerLog, psid),
          ...evalRes,
        };
      } finally {
        sb.teardown();
      }
    },
  },
  {
    id: 'T3_EARLY_CHECKIN_NIGHTBUS',
    title: 'Khách đi xe giường nằm tới Đà Lạt 5h sáng xin nhận sớm (xưng "chị")',
    async run() {
      const sb = createHomestaySandbox({ now: DEFAULT_NOW_VN });
      setMessageDebounceMs(0);
      setTypingSimulationEnabled(false);
      try {
        const psid = 'tone_t3';
        const msg = 'Chị đi xe giường nằm tới Đà Lạt 5h sáng ngày 24/12, 2 người, có nhận phòng sớm được không em?';
        await handleIncomingCustomerMessage({ psid, text: msg });
        const bubbles = sb.getMessengerTexts(psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 480 });
        return {
          userTurns: [msg],
          bubbles,
          timeline: formatTimeline(sb.messengerLog, psid),
          ...evalRes,
        };
      } finally {
        sb.teardown();
      }
    },
  },
  {
    id: 'T4_CLEANING_BUFFER',
    title: 'Khách xin check-in 12h45 vướng giờ dọn phòng 2h sau ca trả 12h00 (xưng "anh")',
    async run() {
      const sb = createHomestaySandbox({
        now: DEFAULT_NOW_VN,
        bookings: [
          {
            booking_id: 'DL261223-PREV',
            psid: 'prev_guest',
            customer_name: 'Khách Trước',
            phone: '0909000111',
            room_id: 'DL-THONG',
            unit_no: '1',
            check_in: '2026-12-23 14:00:00',
            check_out: '2026-12-24 12:00:00',
            guests: '2',
            total_amount: '500000',
            deposit_amount: '250000',
            status: 'CONFIRMED',
            hold_expires_at: '',
            note: '',
          },
        ],
      });
      setMessageDebounceMs(0);
      setTypingSimulationEnabled(false);
      try {
        const psid = 'tone_t4';
        const msg = 'Anh muốn check-in Phòng Đồi Thông lúc 12h45 ngày 24/12, 2 người tới 25/12 được không em?';
        await handleIncomingCustomerMessage({ psid, text: msg });
        const bubbles = sb.getMessengerTexts(psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 460 });
        if (bubbles.join(' ').toLowerCase().includes('cleaning_buffer')) {
          evalRes.pass = false;
          evalRes.issues.push('Lộ tên biến kỹ thuật cleaning_buffer cho khách');
        }
        return {
          userTurns: [msg],
          bubbles,
          timeline: formatTimeline(sb.messengerLog, psid),
          ...evalRes,
        };
      } finally {
        sb.teardown();
      }
    },
  },
  {
    id: 'T5_DEPOSIT_QR',
    title: 'Chốt phòng gửi QR + thông tin chuyển khoản cọc ấm áp (ảnh QR phải gửi trước chữ)',
    async run() {
      const sb = createHomestaySandbox({ now: DEFAULT_NOW_VN });
      setMessageDebounceMs(0);
      setTypingSimulationEnabled(false);
      try {
        const psid = 'tone_t5';
        await handleIncomingCustomerMessage({
          psid,
          text: 'Cho anh chốt Phòng Săn Mây từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé.',
        });
        sb.clearLogs();
        await handleIncomingCustomerMessage({
          psid,
          text: 'Anh là Trần Minh, số 0901234567. Em giữ phòng gửi QR giúp anh nha.',
        });

        const bubbles = sb.getMessengerTexts(psid);
        const timeline = formatTimeline(sb.messengerLog, psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 480 });
        const qrIdx = timeline.findIndex((t) => t.startsWith('[UPLOAD_IMAGE:') || t === '[ATTACHMENT: image]');
        const firstTextIdx = timeline.findIndex((t) => t.startsWith('[TEXT]:'));
        if (qrIdx === -1) {
          evalRes.pass = false;
          evalRes.issues.push('Chưa gửi ảnh mã QR');
        } else if (firstTextIdx !== -1 && qrIdx > firstTextIdx) {
          evalRes.pass = false;
          evalRes.issues.push('Thứ tự bị đảo: text gửi trước ảnh QR');
        }
        return {
          userTurns: [
            'Cho anh chốt Phòng Săn Mây từ 26/12 đến 28/12 (2 đêm) cho 2 người nhé.',
            'Anh là Trần Minh, số 0901234567. Em giữ phòng gửi QR giúp anh nha.',
          ],
          bubbles,
          timeline,
          ...evalRes,
        };
      } finally {
        sb.teardown();
      }
    },
  },
  {
    id: 'T6_RECEIPT_ACK',
    title: 'Khách gửi ảnh bill chuyển khoản (ấm áp, giữ HOLD, không tự xác nhận đã nhận tiền)',
    async run() {
      const sb = createHomestaySandbox({
        now: DEFAULT_NOW_VN,
        bookings: [
          {
            booking_id: 'DL261222-T6',
            psid: 'tone_t6',
            customer_name: 'Chị Lan',
            phone: '0908889990',
            room_id: 'DL-MAY',
            unit_no: '1',
            check_in: '2026-12-26 14:00:00',
            check_out: '2026-12-28 12:00:00',
            guests: '2',
            total_amount: '1350000',
            deposit_amount: '675000',
            status: 'HOLD',
            hold_expires_at: '2026-12-22 09:30:00',
            note: '',
          },
        ],
      });
      setMessageDebounceMs(0);
      setTypingSimulationEnabled(false);
      setReceiptClassifier(async () => ({ isReceipt: true, reason: 'mock_receipt' }));
      try {
        const psid = 'tone_t6';
        await handleIncomingCustomerMessage({
          psid,
          text: 'Chị chuyển khoản cọc rồi nha em',
          attachments: [{ type: 'image', payload: { url: 'mock://receipt.png' } }],
        });

        const bubbles = sb.getMessengerTexts(psid);
        const evalRes = evaluateTurnTone(bubbles, { maxQuestions: 2, maxBubbleChars: 420 });
        const booking = sb.getTabObjects('BOOKINGS')[0];
        if (booking.status !== 'HOLD') {
          evalRes.pass = false;
          evalRes.issues.push(`Trạng thái đơn bị đổi sai thành ${booking.status} (phải giữ HOLD)`);
        }
        return {
          userTurns: ['[Ảnh bill chuyển khoản] Chị chuyển khoản cọc rồi nha em'],
          bubbles,
          timeline: formatTimeline(sb.messengerLog, psid),
          ...evalRes,
        };
      } finally {
        resetReceiptClassifier();
        sb.teardown();
      }
    },
  },
];

async function main() {
  if (!process.env.GEMINI_API_KEY) {
    console.error('Thiếu GEMINI_API_KEY trong .env để chạy test-human-tone.js');
    process.exit(1);
  }

  console.log('=== KIỂM THỬ GIỌNG VĂN LỄ TÂN SODA HOUSE (6 KỊCH BẢN) ===\n');
  const results = [];
  let passedCount = 0;

  try {
    for (const sc of SCENARIOS) {
      const res = await sc.run();
      results.push({ id: sc.id, title: sc.title, ...res });
      if (res.pass) passedCount += 1;

      console.log(`${res.pass ? '✅ PASS' : '❌ FAIL'} [${sc.id}] ${sc.title}`);
      console.log(`  Khách: ${res.userTurns.join(' | ')}`);
      res.bubbles.forEach((b, idx) => {
        console.log(`  Bot (bong bóng ${idx + 1}): ${b.replace(/\n/g, '\n    ')}`);
      });
      if (res.issues.length > 0) {
        console.log(`  Lỗi: ${res.issues.join('; ')}`);
      }
      console.log('');
    }
  } finally {
    setTypingSimulationEnabled(true);
    resetMessageDebounceMs();
  }

  const mdLines = [
    '# XEM TRƯỚC GIỌNG VĂN CHATBOT SODA HOUSE (`TONE_PREVIEW.md`)',
    '',
    `- **Thời gian chạy**: ${new Date().toISOString()}`,
    `- **Kết quả**: **${passedCount}/${results.length} PASS**`,
    `- **Prompt nguồn**: \`src/prompts/persona_prompt.md\``,
    '',
    '---',
    '',
  ];

  for (const r of results) {
    mdLines.push(`## ${r.pass ? '✅' : '❌'} ${r.id} — ${r.title}`);
    mdLines.push('');
    mdLines.push('**Khách nhắn:**');
    for (const ut of r.userTurns) {
      mdLines.push(`> ${ut}`);
    }
    mdLines.push('');
    mdLines.push(`**Bot trả lời (${r.bubbles.length} bong bóng):**`);
    r.bubbles.forEach((b, idx) => {
      mdLines.push(`\n*Bong bóng ${idx + 1}:*`);
      mdLines.push('```text');
      mdLines.push(b);
      mdLines.push('```');
    });
    if (r.issues.length > 0) {
      mdLines.push('');
      mdLines.push(`**Lỗi kiểm tra tự động:** ${r.issues.join(' | ')}`);
    }
    mdLines.push('');
    mdLines.push('---');
    mdLines.push('');
  }

  const outPath = path.resolve(process.cwd(), 'TONE_PREVIEW.md');
  fs.writeFileSync(outPath, mdLines.join('\n'), 'utf8');
  console.log(`Đã xuất bản xem trước tại: ${outPath}`);
  console.log(`Tổng kết: ${passedCount}/${results.length} PASS`);

  if (passedCount !== results.length) {
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('Lỗi chạy test-human-tone:', err);
  process.exit(1);
});
