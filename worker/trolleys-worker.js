/* ==========================================================
   Uptown Shop Hop — live trolley positions (Cloudflare Worker)

   Settings → Variables and Secrets:
     OPTIMUS_KEY  (Secret)  Optimus API key
     CLIENT_ID    (Text)    Optimus client ID
     TEST_CODE    (Secret)  any made-up word. Adding ?test=<word> skips the
                            time window and adds device IDs + battery.
   ========================================================== */

// Optimus device ID → unit. Fix a name here if the test drive shows a mix-up.
const UNITS = {
  525208: { name: "Red 1",   line: "Red" },
  525217: { name: "Red 2",   line: "Red" },
  526331: { name: "Red 3",   line: "Red" },
  525245: { name: "Green 1", line: "Green" },
  525285: { name: "Green 2", line: "Green" },
  525979: { name: "Green 3", line: "Green" },   // confirmed Nov 30 (IMEI …5692)
};

// Trolleys are public only in this window (UTC). Dec 3, 2026, 12–10 pm in Grand Rapids.
const SHOW_FROM  = "2026-12-03T17:00:00Z";
const SHOW_UNTIL = "2026-12-04T03:00:00Z";
const STALE_MINUTES = 5;   // a unit that hasn't reported in this long is left off
const POLL_SECONDS = 8;    // ask Optimus at most this often (its limit is about 10 per 10 s)

const API = "https://api3p.optimustracking.com/v1/clients";

// Last known position per device. Optimus only lists units that reported
// recently, so we keep earlier ones until they're too old.
const state = { polledAt: 0, error: "", positions: new Map() };
let pending = null;

async function poll(env) {
  const res = await fetch(`${API}/${encodeURIComponent(env.CLIENT_ID)}/position/latest`, {
    headers: { "api-key": env.OPTIMUS_KEY, accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Optimus answered ${res.status}`);
  const list = await res.json();
  for (const p of Array.isArray(list) ? list : []) {
    const lat = Number(p.latitude), lng = Number(p.longitude);
    const ts = Date.parse(String(p.utcDate || "").replace(/Z?$/, "Z"));   // utcDate has no "Z"
    if (!isFinite(lat) || !isFinite(lng) || !isFinite(ts)) continue;
    const prev = state.positions.get(p.deviceId);
    if (prev && prev.ts > ts) continue;
    state.positions.set(p.deviceId, {
      lat, lng, ts,
      heading: Number(p.azimuth) || 0,
      speed: Number(p.speed) || 0,
      battery: p.battery == null ? null : Number(p.battery),
    });
  }
  state.error = "";
}

const json = (body, maxAge = 5) => new Response(JSON.stringify(body), {
  headers: {
    "content-type": "application/json; charset=utf-8",
    "access-control-allow-origin": "*",
    "cache-control": `public, max-age=${maxAge}`,
  },
});

export default {
  async fetch(request, env) {
    if (request.method === "OPTIONS") {
      return new Response(null, { headers: { "access-control-allow-origin": "*", "access-control-allow-methods": "GET" } });
    }
    const url = new URL(request.url);
    const now = Date.now();
    const test = !!env.TEST_CODE && url.searchParams.get("test") === env.TEST_CODE;
    const open = now >= Date.parse(SHOW_FROM) && now < Date.parse(SHOW_UNTIL);

    if (!open && !test) {
      return json({ live: false, showFrom: SHOW_FROM, showUntil: SHOW_UNTIL, trolleys: [] }, 60);
    }

    // One request to Optimus at a time, at most every POLL_SECONDS
    if (now - state.polledAt >= POLL_SECONDS * 1000) {
      if (!pending) {
        state.polledAt = now;
        pending = poll(env).catch(e => { state.error = String(e.message || e); }).finally(() => { pending = null; });
      }
      await pending;
    }

    const trolleys = [];
    for (const [id, p] of state.positions) {
      const unit = UNITS[id];
      if (!unit && !test) continue;
      if (now - p.ts > STALE_MINUTES * 60 * 1000) continue;
      const t = {
        name: unit ? unit.name : `Unknown ${id}`,
        line: unit ? unit.line : "",
        lat: Math.round(p.lat * 1e5) / 1e5,
        lng: Math.round(p.lng * 1e5) / 1e5,
        heading: Math.round(p.heading),
        moving: p.speed > 1,
        ts: new Date(p.ts).toISOString(),
      };
      if (test) Object.assign(t, { deviceId: id, battery: p.battery, speed: p.speed });
      trolleys.push(t);
    }
    trolleys.sort((a, b) => a.name.localeCompare(b.name));

    const body = { live: true, now: new Date(now).toISOString(), trolleys };
    if (test) Object.assign(body, { test: true, error: state.error || null, polledAt: new Date(state.polledAt).toISOString() });
    return json(body);
  },
};
