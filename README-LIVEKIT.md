# TelePhone — Firebase Cloud Functions + LiveKit Group Video Call (Max 6)

## Project Details
- **Firebase Project ID**: `facetoface-140b9-fbc1f`
- **Firebase Region**: `asia-southeast1`
- **LiveKit WebSocket URL**: `wss://telephone-73fqa5yb.livekit.cloud`
- **LiveKit API Key**: `APIWH6pigFCKTEA`
- **API Secret**: Stored securely in Firebase Secret Manager (`LIVEKIT_API_SECRET`) — never placed in `index.html` or client code.

## Setup & Deployment Steps

1. Install backend dependencies inside `firebase-functions-fcm`:
   ```bash
   cd firebase-functions-fcm
   npm install
   ```

2. Set the LiveKit API Secret in Firebase Secret Manager (and optionally set `LIVEKIT_API_KEY` if changed):
   ```bash
   firebase projects:add facetoface-140b9-fbc1f
   firebase use facetoface-140b9-fbc1f
   firebase functions:secrets:set LIVEKIT_API_SECRET
   ```

3. Deploy Cloud Functions (`getLiveKitToken`, `onIncomingCallSignal`, `sendCallPushWebhook`):
   ```bash
   firebase deploy --only functions
   ```

4. After deployment, your token endpoint will be:
   `https://asia-southeast1-facetoface-140b9-fbc1f.cloudfunctions.net/getLiveKitToken`
   (You can also update or override it anytime in **Settings -> Calls & Media -> LiveKit Group Video Room (Max 6)** or directly in the Group Video Call modal.)
