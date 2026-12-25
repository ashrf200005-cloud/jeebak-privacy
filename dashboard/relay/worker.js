// Jeebak FCM sender relay — Cloudflare Worker (free tier, cron every minute)
// Reads queued docs from Firestore `notifications`, sends via FCM HTTP v1,
// writes back status sent/failed. No paid services.
//
// Required Worker secrets (wrangler secret put):
//   FIREBASE_SERVICE_ACCOUNT_JSON  full service-account JSON for project
//                                  gen-lang-client-0655404979 (one line)
//   RELAY_SECRET                   any long random string (manual /run auth)
// Optional vars: FIRESTORE_DATABASE_ID (defaults below)

const PROJECT_ID = "gen-lang-client-0655404979";
const DEFAULT_DB = "ai-studio-android-jeebak-0c6f4ecb-588e-4e32-af94-21411b19beb6";
const TOPICS = { all: "all_users", guests: "guests", registered: "registered" };

export default {
  async scheduled(event, env, ctx) {
    ctx.waitUntil(processQueue(env));
  },
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.pathname === "/run" && request.method === "POST") {
      if (request.headers.get("authorization") !== `Bearer ${env.RELAY_SECRET}`) {
        return new Response("unauthorized", { status: 401 });
      }
      const result = await processQueue(env);
      return Response.json(result);
    }
    return new Response("jeebak relay ok", { status: 200 });
  },
};

function dbId(env) { return env.FIRESTORE_DATABASE_ID || DEFAULT_DB; }
function fsBase(env) {
  return `https://firestore.googleapis.com/v1/projects/${PROJECT_ID}/databases/${dbId(env)}/documents`;
}

// ---- Google OAuth2 via service-account JWT (RS256, WebCrypto) ----
let cachedToken = null;
async function accessToken(env) {
  if (cachedToken && cachedToken.exp > Date.now() + 60000) return cachedToken.value;
  const sa = JSON.parse(env.FIREBASE_SERVICE_ACCOUNT_JSON);
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: "RS256", typ: "JWT" };
  const claims = {
    iss: sa.client_email,
    scope: "https://www.googleapis.com/auth/datastore https://www.googleapis.com/auth/firebase.messaging",
    aud: "https://oauth2.googleapis.com/token",
    iat: now, exp: now + 3600,
  };
  const enc = (o) => btoa(JSON.stringify(o)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const unsigned = `${enc(header)}.${enc(claims)}`;
  const pem = sa.private_key.replace(/-----BEGIN PRIVATE KEY-----/, "")
    .replace(/-----END PRIVATE KEY-----/, "").replace(/\s+/g, "");
  const keyBytes = Uint8Array.from(atob(pem), (c) => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("pkcs8", keyBytes,
    { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"]);
  const sig = await crypto.subtle.sign("RSASSA-PKCS1-v1_5", key,
    new TextEncoder().encode(unsigned));
  const sigB64 = btoa(String.fromCharCode(...new Uint8Array(sig)))
    .replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  const jwt = `${unsigned}.${sigB64}`;
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: `grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=${jwt}`,
  });
  if (!res.ok) throw new Error("oauth failed: " + (await res.text()));
  const data = await res.json();
  cachedToken = { value: data.access_token, exp: Date.now() + data.expires_in * 1000 };
  return cachedToken.value;
}

// ---- Firestore REST helpers ----
function fieldValue(f) {
  if (!f) return undefined;
  if ("stringValue" in f) return f.stringValue;
  if ("integerValue" in f) return Number(f.integerValue);
  if ("doubleValue" in f) return f.doubleValue;
  if ("booleanValue" in f) return f.booleanValue;
  if ("timestampValue" in f) return f.timestampValue;
  if ("nullValue" in f) return null;
  return undefined;
}
function docToObject(doc) {
  const out = { _name: doc.name };
  for (const [k, v] of Object.entries(doc.fields || {})) out[k] = fieldValue(v);
  return out;
}

async function dueNotifications(env, token) {
  const res = await fetch(`${fsBase(env)}:runQuery`, {
    method: "POST",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: "notifications" }],
        where: {
          compositeFilter: {
            op: "AND",
            filters: [
              { fieldFilter: { field: { fieldPath: "status" }, op: "EQUAL",
                  value: { stringValue: "queued" } } },
              { fieldFilter: { field: { fieldPath: "scheduledAt" }, op: "LESS_THAN_OR_EQUAL",
                  value: { timestampValue: new Date().toISOString() } } },
            ],
          },
        },
        limit: 20,
      },
    }),
  });
  if (!res.ok) throw new Error("firestore query failed: " + (await res.text()));
  const rows = await res.json();
  return rows.filter((r) => r.document).map((r) => docToObject(r.document));
}

async function patchDoc(env, token, name, fields) {
  const mask = Object.keys(fields).map((f) => `updateMask.fieldPaths=${f}`).join("&");
  const body = { fields: {} };
  for (const [k, v] of Object.entries(fields)) {
    body.fields[k] = typeof v === "string" && /^\d{4}-\d{2}-\d{2}T/.test(v)
      ? { timestampValue: v } : { stringValue: String(v) };
  }
  const res = await fetch(`https://firestore.googleapis.com/v1/${name}?${mask}`, {
    method: "PATCH",
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error("patch failed: " + (await res.text()));
}

async function userToken(env, token, userId) {
  const res = await fetch(`${fsBase(env)}/users/${encodeURIComponent(userId)}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!res.ok) return null;
  const doc = await res.json();
  return fieldValue(doc.fields?.fcmToken) || null;
}

async function sendFcm(env, token, notif) {
  const message = {
    notification: { title: notif.title || "", body: notif.body || "" },
    data: { type: "admin_notification", notificationId: notif._name.split("/").pop() },
    android: { priority: "high", notification: { channel_id: "jeebak_general" } },
  };
  if (notif.targetType === "user") {
    const t = await userToken(env, token, notif.target);
    if (!t) throw new Error("user has no fcmToken: " + notif.target);
    message.token = t;
  } else {
    message.topic = TOPICS[notif.targetType] || TOPICS[notif.target] || "all_users";
  }
  const res = await fetch(
    `https://fcm.googleapis.com/v1/projects/${PROJECT_ID}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify({ message }),
    });
  if (!res.ok) throw new Error("fcm failed: " + (await res.text()));
  return (await res.json()).name;
}

async function processQueue(env) {
  const token = await accessToken(env);
  const due = await dueNotifications(env, token);
  const results = [];
  for (const notif of due) {
    try {
      const messageId = await sendFcm(env, token, notif);
      await patchDoc(env, token, notif._name, {
        status: "sent", sentAt: new Date().toISOString(), fcmMessageId: messageId,
      });
      results.push({ id: notif._name, status: "sent" });
    } catch (e) {
      try {
        await patchDoc(env, token, notif._name, {
          status: "failed", error: String(e.message || e).slice(0, 500),
        });
      } catch (_) {}
      results.push({ id: notif._name, status: "failed", error: String(e.message || e) });
    }
  }
  return { processed: results.length, results };
}
