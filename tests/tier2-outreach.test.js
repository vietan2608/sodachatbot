import assert from 'node:assert/strict';
import test from 'node:test';
import {
  isInstagramRecipient,
  parseRecipient,
  resetMessengerTransport,
  sendImageFromBuffer,
  sendImageUrl,
  sendPrivateReplyByCommentId,
  sendText,
  setMessengerTransport,
} from '../src/services/messenger.js';
import { processMessengerWebhook } from '../src/server.js';

test('sendPrivateReplyByCommentId sends Facebook private reply payload', async () => {
  const captured = [];
  process.env.FB_PAGE_ID = '101759054678553';
  setMessengerTransport(async (event) => {
    captured.push(event);
    return { recipient_id: 'PSID_1', message_id: 'mid.1' };
  });

  try {
    const res = await sendPrivateReplyByCommentId({
      platform: 'facebook',
      commentId: 'FB_COMMENT_123',
      text: 'Chào bạn, tụi mình hỗ trợ báo giá ngay ạ!',
    });
    assert.equal(res.message_id, 'mid.1');
    assert.equal(captured.length, 1);
    assert.deepEqual(captured[0], {
      type: 'private_reply',
      platform: 'facebook',
      commentId: 'FB_COMMENT_123',
      text: 'Chào bạn, tụi mình hỗ trợ báo giá ngay ạ!',
      targetId: '101759054678553',
    });
  } finally {
    resetMessengerTransport();
  }
});

test('sendPrivateReplyByCommentId sends Instagram private reply payload', async () => {
  const captured = [];
  setMessengerTransport(async (event) => {
    captured.push(event);
    return { recipient_id: 'IG_USER_99', message_id: 'mid.2' };
  });

  try {
    const res = await sendPrivateReplyByCommentId({
      platform: 'instagram',
      commentId: 'IG_COMMENT_456',
      igUserId: '17841444851604259',
      text: 'Chào bạn, tụi mình gửi báo giá qua DM nha!',
    });
    assert.equal(res.message_id, 'mid.2');
    assert.equal(captured.length, 1);
    assert.equal(captured[0].platform, 'instagram');
    assert.equal(captured[0].commentId, 'IG_COMMENT_456');
    assert.equal(captured[0].targetId, '17841444851604259');
  } finally {
    resetMessengerTransport();
  }
});

test('sendPrivateReplyByCommentId rejects unsupported platforms and missing commentId', async () => {
  await assert.rejects(
    () =>
      sendPrivateReplyByCommentId({
        platform: 'threads',
        commentId: 'TH_1',
        text: 'hello',
      }),
    /Unsupported private reply platform/
  );

  await assert.rejects(
    () =>
      sendPrivateReplyByCommentId({
        platform: 'facebook',
        commentId: '',
        text: 'hello',
      }),
    /requires commentId/
  );

  await assert.rejects(
    () =>
      sendPrivateReplyByCommentId({
        platform: 'instagram',
        commentId: 'IG_1',
        text: '',
      }),
    /requires non-empty text/
  );
});

test('parseRecipient and isInstagramRecipient detect ig: prefix cleanly', () => {
  assert.deepEqual(parseRecipient('ig:17841999'), {
    channel: 'instagram',
    id: '17841999',
  });
  assert.deepEqual(parseRecipient('123456'), {
    channel: 'facebook',
    id: '123456',
  });
  assert.equal(isInstagramRecipient('ig:17841999'), true);
  assert.equal(isInstagramRecipient('123456'), false);
});

test('sendText and sendImageUrl route ig: recipients to Instagram without messaging_type', async () => {
  const captured = [];
  setMessengerTransport(async (event) => {
    captured.push(event);
    return { recipient_id: '17841999', message_id: 'mid.ig.1' };
  });

  try {
    await sendText('ig:17841999', 'Xin chào');
    await sendImageUrl('ig:17841999', 'https://vietqr.app/img?acc=1');

    assert.equal(captured.length, 2);
    assert.equal(captured[0].channel, 'instagram');
    assert.equal(captured[0].payload.recipient.id, '17841999');
    assert.equal('messaging_type' in captured[0].payload, false);
    assert.equal(captured[0].payload.message.text, 'Xin chào');

    assert.equal(captured[1].channel, 'instagram');
    assert.equal(captured[1].payload.recipient.id, '17841999');
    assert.equal(captured[1].payload.message.attachment.type, 'image');
    assert.equal(captured[1].payload.message.attachment.payload.url, 'https://vietqr.app/img?acc=1');
    assert.equal('is_reusable' in captured[1].payload.message.attachment.payload, false);

    await assert.rejects(
      () => sendImageFromBuffer('ig:17841999', Buffer.from([1, 2, 3]), 'qr.png', 'image/png'),
      /Instagram DM does not support/
    );
  } finally {
    resetMessengerTransport();
  }
});

test('processMessengerWebhook ignores Instagram echoes and self-sent events', async () => {
  const captured = [];
  setMessengerTransport(async (event) => {
    captured.push(event);
    return { ok: true };
  });

  try {
    await processMessengerWebhook({
      object: 'instagram',
      entry: [
        {
          id: '17841444851604259',
          messaging: [
            {
              sender: { id: '17841999' },
              recipient: { id: '17841444851604259' },
              message: { is_echo: true, text: 'echo' },
            },
            {
              sender: { id: '17841444851604259' },
              recipient: { id: '17841999' },
              message: { text: 'self sent' },
            },
            {
              sender: { id: '17841999' },
              recipient: { id: '17841444851604259' },
              read: { mid: 'mid.x' },
            },
          ],
        },
      ],
    });
    assert.equal(captured.length, 0);
  } finally {
    resetMessengerTransport();
  }
});
