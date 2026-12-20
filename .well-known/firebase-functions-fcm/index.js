const { onValueCreated } = require('firebase-functions/v2/database');
const { onRequest } = require('firebase-functions/v2/https');
const { defineSecret } = require('firebase-functions/params');
const { initializeApp } = require('firebase-admin/app');
const { getDatabase } = require('firebase-admin/database');
const { getMessaging } = require('firebase-admin/messaging');
const { AccessToken, RoomServiceClient } = require('livekit-server-sdk');

initializeApp();

const LIVEKIT_API_KEY = defineSecret('LIVEKIT_API_KEY');
const LIVEKIT_API_SECRET = defineSecret('LIVEKIT_API_SECRET');

const DEFAULT_LIVEKIT_WS_URL = 'wss://telephone-73fqa5yb.livekit.cloud';
const DEFAULT_LIVEKIT_API_KEY = 'APIWH6pigFCKTEA';
const MAX_GROUP_PARTICIPANTS = 6;

function normalizeRoomName(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 100);
}

function normalizeIdentity(raw) {
  return String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '_')
    .slice(0, 80);
}

function getLiveKitHttpUrl(wsUrl) {
  const clean = String(wsUrl || DEFAULT_LIVEKIT_WS_URL).trim();
  if (clean.startsWith('wss://')) return 'https://' + clean.slice(6);
  if (clean.startsWith('ws://')) return 'http://' + clean.slice(5);
  return clean.replace(/\/+$/, '');
}

function resolveApiKey() {
  try {
    const secretKey = LIVEKIT_API_KEY.value();
    if (secretKey && String(secretKey).trim()) return String(secretKey).trim();
  } catch (e) {}
  if (process.env.LIVEKIT_API_KEY && String(process.env.LIVEKIT_API_KEY).trim()) {
    return String(process.env.LIVEKIT_API_KEY).trim();
  }
  return DEFAULT_LIVEKIT_API_KEY;
}

function resolveApiSecret() {
  try {
    const secretVal = LIVEKIT_API_SECRET.value();
    if (secretVal && String(secretVal).trim()) return String(secretVal).trim();
  } catch (e) {}
  return process.env.LIVEKIT_API_SECRET ? String(process.env.LIVEKIT_API_SECRET).trim() : '';
}

exports.getLiveKitToken = onRequest(
  {
    region: 'asia-southeast1',
    cors: true,
    secrets: [LIVEKIT_API_KEY, LIVEKIT_API_SECRET]
  },
  async (req, res) => {
    if (req.method === 'OPTIONS') {
      res.status(204).send('');
      return;
    }
    if (req.method !== 'POST' && req.method !== 'GET') {
      res.status(405).json({ error: 'Method not allowed' });
      return;
    }

    const body = req.method === 'POST' ? (req.body || {}) : (req.query || {});
    const roomName = normalizeRoomName(body.roomName || body.room || '');
    const participantIdentity = normalizeIdentity(body.identity || body.participantIdentity || '');
    const participantName = String(body.name || body.participantName || participantIdentity || 'Guest').trim().slice(0, 80);
    const maxParticipants = Math.min(
      MAX_GROUP_PARTICIPANTS,
      Math.max(2, Number(body.maxParticipants || MAX_GROUP_PARTICIPANTS) || MAX_GROUP_PARTICIPANTS)
    );

    if (!roomName || !participantIdentity) {
      res.status(400).json({ error: 'roomName and identity are required' });
      return;
    }

    const apiKey = resolveApiKey();
    const apiSecret = resolveApiSecret();
    const wsUrl = String(body.wsUrl || process.env.LIVEKIT_URL || DEFAULT_LIVEKIT_WS_URL).trim();

    if (!apiKey || !apiSecret) {
      res.status(500).json({ error: 'LIVEKIT_API_SECRET is not configured in Firebase Secret Manager' });
      return;
    }

    try {
      const hostUrl = getLiveKitHttpUrl(wsUrl);
      const roomService = new RoomServiceClient(hostUrl, apiKey, apiSecret);

      // Ensure room exists with maxParticipants cap (6) and check current participants
      let currentParticipants = [];
      try {
        currentParticipants = await roomService.listParticipants(roomName);
      } catch (listErr) {
        // Room may not exist yet; create it with maxParticipants = 6
        try {
          await roomService.createRoom({
            name: roomName,
            maxParticipants,
            emptyTimeout: 300
          });
        } catch (createErr) {
          // Ignore if created concurrently by another participant
        }
        try {
          currentParticipants = await roomService.listParticipants(roomName);
        } catch (e2) {
          currentParticipants = [];
        }
      }

      const alreadyInRoom = currentParticipants.some(
        (p) => p && p.identity === participantIdentity
      );
      if (!alreadyInRoom && currentParticipants.length >= maxParticipants) {
        res.status(409).json({
          error: 'Room is full',
          code: 'ROOM_FULL',
          maxParticipants,
          currentCount: currentParticipants.length
        });
        return;
      }

      const at = new AccessToken(apiKey, apiSecret, {
        identity: participantIdentity,
        name: participantName,
        ttl: '4h'
      });

      at.addGrant({
        room: roomName,
        roomJoin: true,
        canPublish: true,
        canSubscribe: true,
        canPublishData: true
      });

      const token = await at.toJwt();
      res.status(200).json({
        token,
        url: wsUrl,
        roomName,
        identity: participantIdentity,
        maxParticipants
      });
    } catch (err) {
      console.error('LiveKit token generation error:', err);
      res.status(500).json({ error: 'Failed to generate LiveKit access token' });
    }
  }
);

exports.onIncomingCallSignal = onValueCreated(
  {
    ref: '/facetoface_shared_v1/call_signals/{signalId}',
    region: 'asia-southeast1'
  },
  async (event) => {
    const sig = event.data.val();
    if (!sig || sig.status !== 'ringing' || !sig.toRoom) return null;

    const db = getDatabase();
    const tokensSnap = await db.ref(`/facetoface_shared_v1/fcm_tokens/${sig.toRoom}`).get();
    if (!tokensSnap.exists()) return null;

    const rawTokens = tokensSnap.val();
    const tokens = Array.isArray(rawTokens)
      ? rawTokens.filter(Boolean)
      : (typeof rawTokens === 'object' && rawTokens ? Object.values(rawTokens).filter(Boolean) : []);

    if (!tokens.length) return null;

    const callerName = String(sig.callerName || sig.fromRoom || 'TelePhone');
    const callType = sig.callType === 'audio' ? 'Audio' : 'Video';

    const message = {
      tokens,
      notification: {
        title: `${callerName} · Incoming ${callType} Call`,
        body: 'Tap to open TelePhone and answer'
      },
      data: {
        callerName,
        callType: sig.callType || 'video',
        fromRoom: String(sig.fromRoom || ''),
        toRoom: String(sig.toRoom || ''),
        signalKey: String(event.params.signalId || '')
      },
      android: {
        priority: 'high',
        notification: {
          channelId: 'telephone_calls',
          sound: 'default',
          priority: 'max'
        }
      },
      apns: {
        headers: { 'apns-priority': '10' },
        payload: {
          aps: {
            sound: 'default',
            contentAvailable: true
          }
        }
      },
      webpush: {
        headers: {
          Urgency: 'high',
          TTL: '60'
        },
        notification: {
          title: `${callerName} · Incoming ${callType} Call`,
          body: 'Tap to open TelePhone and answer',
          icon: './telephone-512x512.png',
          badge: './telephone-192x192.png',
          tag: 'telephone-incoming-call',
          renotify: true,
          requireInteraction: true,
          vibrate: [700, 280, 700, 280, 700, 280, 700],
          actions: [
            { action: 'accept', title: 'Answer' },
            { action: 'reject', title: 'Decline' }
          ]
        }
      }
    };

    const response = await getMessaging().sendEachForMulticast(message);
    return { successCount: response.successCount, failureCount: response.failureCount };
  }
);

exports.sendCallPushWebhook = onRequest({ region: 'asia-southeast1', cors: true }, async (req, res) => {
  if (req.method !== 'POST') {
    res.status(405).json({ error: 'Method not allowed' });
    return;
  }
  const { token, tokens, callerName = 'TelePhone', callType = 'video', fromRoom = '', toRoom = '' } = req.body || {};
  const targetTokens = Array.isArray(tokens) ? tokens.filter(Boolean) : (token ? [token] : []);
  if (!targetTokens.length) {
    res.status(400).json({ error: 'Missing FCM device token(s)' });
    return;
  }
  const labelType = callType === 'audio' ? 'Audio' : 'Video';
  const result = await getMessaging().sendEachForMulticast({
    tokens: targetTokens,
    notification: {
      title: `${callerName} · Incoming ${labelType} Call`,
      body: 'Tap to answer incoming call'
    },
    data: {
      callerName: String(callerName),
      callType: String(callType),
      fromRoom: String(fromRoom),
      toRoom: String(toRoom)
    }
  });
  res.json({ successCount: result.successCount, failureCount: result.failureCount });
});
