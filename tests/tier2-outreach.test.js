import assert from 'node:assert/strict';
import test from 'node:test';
import {
  resetMessengerTransport,
  sendPrivateReplyByCommentId,
  setMessengerTransport,
} from '../src/services/messenger.js';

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
