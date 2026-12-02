'use strict';
/*
 * GEÇİCİ DEMO SUNUCUSU (mock) — gerçek backend değildir.
 * Arkadaşının Node+Express+PostgreSQL backend'inin DÖNDÜRDÜĞÜ JSON biçimini
 * birebir taklit eder, böylece frontend gerçek veriyle çalışıyormuş gibi görünür.
 * Gerçek backend hazır olunca frontend'teki API_BASE'i ona çevirmek yeterli.
 *
 * Çalıştırma:  node frontend/server.js   ->  http://localhost:3000
 * Ek bağımlılık YOK (yalnız Node yerleşik 'http').
 */
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = Number(process.env.PORT || 3000);
const TZ_OFFSET_MIN = 180; // Europe/Istanbul = UTC+3 (yıl boyu)
const DEVICE = 'panel-01';
const DAYS = 8;            // son 8 yerel gün için veri üret
const R = Math.PI / 180, Dg = 180 / Math.PI;
const LAT = 41.03, LON = 28.57;

// ---------------- güneş konumu (NOAA yaklaşımı) ----------------
function solarPos(date) {
  const JD = date.getTime() / 86400000 + 2440587.5, T = (JD - 2451545) / 36525;
  let L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360; if (L0 < 0) L0 += 360;
  const M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
  const e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
  const C = Math.sin(M * R) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * R) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * R) * 0.000289;
  const lambda = L0 + C - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * T) * R);
  const eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
  const eps = eps0 + 0.00256 * Math.cos((125.04 - 1934.136 * T) * R);
  const delta = Dg * Math.asin(Math.sin(eps * R) * Math.sin(lambda * R));
  let y = Math.tan(eps / 2 * R); y = y * y;
  const EoT = 4 * Dg * (y * Math.sin(2 * L0 * R) - 2 * e * Math.sin(M * R) + 4 * e * y * Math.sin(M * R) * Math.cos(2 * L0 * R) - 0.5 * y * y * Math.sin(4 * L0 * R) - 1.25 * e * e * Math.sin(2 * M * R));
  const mins = date.getUTCHours() * 60 + date.getUTCMinutes() + date.getUTCSeconds() / 60;
  let TST = (mins + EoT + 4 * LON) % 1440; if (TST < 0) TST += 1440;
  const HA = TST / 4 - 180, latR = LAT * R, dR = delta * R;
  let cosZ = Math.sin(latR) * Math.sin(dR) + Math.cos(latR) * Math.cos(dR) * Math.cos(HA * R);
  cosZ = Math.max(-1, Math.min(1, cosZ));
  const zen = Dg * Math.acos(cosZ); let el = 90 - zen;
  let caz = (Math.sin(latR) * Math.cos(zen * R) - Math.sin(dR)) / (Math.cos(latR) * Math.sin(zen * R));
  caz = Math.max(-1, Math.min(1, caz));
  let az = Dg * Math.acos(caz);
  az = HA > 0 ? (az + 180) % 360 : (540 - az) % 360;
  return { el, az };
}

// ---------------- tarih yardımcıları (yerel = UTC+3) ----------------
function localParts(utcMs) {
  const d = new Date(utcMs + TZ_OFFSET_MIN * 60000);
  return { y: d.getUTCFullYear(), mo: d.getUTCMonth(), d: d.getUTCDate(),
    min: d.getUTCHours() * 60 + d.getUTCMinutes() };
}
function localDateStr(y, mo, d) {
  return y + '-' + String(mo + 1).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}
function utcMsFor(y, mo, d, minOfDay) {
  return Date.UTC(y, mo, d, 0, 0, 0) + minOfDay * 60000 - TZ_OFFSET_MIN * 60000;
}

// ---------------- veri üretimi (gün bazında, önbellekli) ----------------
const cache = new Map(); // dateStr -> [minuteRecord]
// her gün için sabit ama "rastgele görünen" bulut/gürültü (tohum = gün)
function seeded(n) { let x = Math.sin(n) * 10000; return x - Math.floor(x); }

function genDay(y, mo, d, upToLocalMin) {
  const key = localDateStr(y, mo, d) + '|' + (upToLocalMin == null ? 'full' : upToLocalMin);
  if (cache.has(key)) return cache.get(key);
  const daySeed = y * 372 + mo * 31 + d;
  const cloudiness = 0.78 + 0.22 * seeded(daySeed);          // 0.78..1.0 günlük genel açıklık
  const gapStart = 760 + Math.floor(seeded(daySeed + 7) * 180); // kısa kesinti başlangıcı
  const gapLen = 8 + Math.floor(seeded(daySeed + 9) * 22);      // 8..30 dk kesinti
  // solar öğle ~ EoT dahil; basitçe öğleyi tarayarak maxEl bul
  let maxEl = 0;
  for (let m = 540; m <= 900; m += 15) { const p = solarPos(new Date(utcMsFor(y, mo, d, m))); if (p.el > maxEl) maxEl = p.el; }
  const maxInt = Math.max(0.05, Math.sin(maxEl * R));
  const recs = [];
  let boot = 4; // bugünkü açılış sayacı
  for (let m = 300; m <= 1100; m++) {
    if (upToLocalMin != null && m > upToLocalMin) break;
    const utcMs = utcMsFor(y, mo, d, m);
    const sun = solarPos(new Date(utcMs));
    if (sun.el < 0.5) continue; // yalnız gündüz kayıt gönderiliyor (gece park/uyku)
    // kesinti penceresi -> kayıt yok (kapsama düşsün)
    if (m >= gapStart && m < gapStart + gapLen) continue;
    const intensity = Math.max(0, Math.sin(sun.el * R));
    let norm = Math.min(1, intensity / maxInt);
    // dakika bazında küçük gürültü + bulut
    const nz = 0.92 + 0.08 * seeded(daySeed * 1.3 + m);
    const cloud = cloudiness * (0.9 + 0.1 * Math.sin(m / 40 + daySeed));
    // sabit panel sabah/akşam açı kaybı (öğleden uzaklaştıkça düşer)
    const noonMin = 780; // ~13:00 yerel
    const ff = Math.max(0.35, Math.cos(Math.min(1, Math.abs(m - noonMin) / 330) * (Math.PI / 2) * 0.95));
    const trkPower = 18 * norm * cloud * nz;          // ~18 W tepe (küçük panel)
    const fixPower = 18 * norm * cloud * nz * ff * 0.9;
    const trkV = 5.9 + 0.5 * norm + 0.05 * seeded(m + 1);
    const fixV = 5.7 + 0.45 * norm + 0.05 * seeded(m + 2);
    const trkMA = trkV > 0 ? trkPower / trkV * 1000 : 0;  // INA219 aralığında (~3 A tepe)
    const fixMA = fixV > 0 ? fixPower / fixV * 1000 : 0;
    const err = 0.3 + 0.9 * Math.abs(seeded(m + 3) - 0.5) + (norm < 0.25 ? 1.2 : 0); // sabah/akşam hata artar
    // ~%8 dakikada sensör gürültüsü -> eksik ölçüm (alınır ama "tam" sayılmaz)
    const bad = seeded(daySeed * 2.1 + m) < 0.08;
    recs.push({
      ts: new Date(utcMs).toISOString(),
      localMin: m,
      night: false,
      n: 5, trk_ok: bad ? 2 : 5, fix_ok: bad ? 3 : 5,
      trk_power_w: round1(trkPower), fix_power_w: round1(fixPower),
      trk_wh: round3(trkPower / 60), fix_wh: round3(fixPower / 60),
      trk_v: round2(trkV), fix_v: round2(fixV),
      trk_ma: round1(trkMA), fix_ma: round1(fixMA),
      sun_az: round1(sun.az), sun_el: round1(sun.el),
      servo_az: round1(sun.az + (seeded(m + 5) - 0.5) * 1.2),
      servo_el: round1(sun.el + (seeded(m + 6) - 0.5) * 1.2),
      err: round2(err),
      boot,
    });
  }
  cache.set(key, recs);
  return recs;
}
const round1 = (v) => Math.round(v * 10) / 10;
const round2 = (v) => Math.round(v * 100) / 100;
const round3 = (v) => Math.round(v * 1000) / 1000;

function recentLocalDates() {
  const now = Date.now();
  const out = [];
  for (let i = DAYS - 1; i >= 0; i--) {
    const lp = localParts(now - i * 86400000);
    out.push({ y: lp.y, mo: lp.mo, d: lp.d, str: localDateStr(lp.y, lp.mo, lp.d) });
  }
  return out;
}
function todayParts() { return localParts(Date.now()); }

function dayRecords(str, opts) {
  const [y, mo, d] = str.split('-').map(Number);
  const tp = todayParts();
  const isToday = (y === tp.y && mo === (tp.mo + 1) && d === tp.d);
  return genDay(y, mo - 1, d, (isToday && !(opts && opts.full)) ? tp.min : null);
}

// ---------------- toplayıcılar (gerçek backend mantığı) ----------------
function dailySummary(str) {
  const recs = dayRecords(str, { full: false });
  if (!recs.length) return null;
  let trk = 0, fix = 0, tp = 0, fp = 0, complete = 0;
  for (const r of recs) {
    if (!r.night && r.trk_ok === r.n && r.fix_ok === r.n) {
      trk += r.trk_wh; fix += r.fix_wh; complete++;
      if (r.trk_power_w > tp) tp = r.trk_power_w;
      if (r.fix_power_w > fp) fp = r.fix_power_w;
    }
  }
  const total = recs.length; // ts'si bilinen alınmış tüm örnekler
  return {
    date: str,
    trk_wh: round3(trk), fix_wh: round3(fix),
    gain_wh: round3(trk - fix),
    gain_percent: fix > 0 ? round1((trk - fix) / fix * 100) : null,
    trk_peak_w: tp, fix_peak_w: fp,
    complete_minutes: complete, total_minutes: total,
    coverage_percent: total > 0 ? round1(complete / total * 100) : 0,
  };
}

function seriesFor(str, interval) {
  const recs = dayRecords(str, { full: false });
  const pts = [];
  let cumT = 0, cumF = 0;
  recs.forEach((r, i) => {
    cumT += r.trk_wh; cumF += r.fix_wh;
    if (i % interval !== 0 && i !== recs.length - 1) return;
    pts.push({
      ts: r.ts, night: r.night, n: r.n, trk_ok: r.trk_ok, fix_ok: r.fix_ok,
      trk_wh: r.trk_wh, fix_wh: r.fix_wh,
      trk_v: r.trk_v, trk_ma: r.trk_ma, fix_v: r.fix_v, fix_ma: r.fix_ma,
      sun_az: r.sun_az, sun_el: r.sun_el, servo_az: r.servo_az, servo_el: r.servo_el,
      trk_cumulative_wh: round3(cumT), fix_cumulative_wh: round3(cumF),
    });
  });
  return { device_id: DEVICE, date: str, timezone: 'Europe/Istanbul', points: pts };
}

function statusObj() {
  // en güncel gündüz kaydı (bugün yoksa en son dolu gün)
  const dates = recentLocalDates();
  let last = null;
  for (let i = dates.length - 1; i >= 0 && !last; i--) {
    const recs = dayRecords(dates[i].str, { full: false });
    if (recs.length) last = recs[recs.length - 1];
  }
  const nowIso = new Date().toISOString();
  if (!last) {
    return { device_id: DEVICE, online: false, last_record_at: null, ts: null, night: null,
      uptime_s: null, boot: null, trk: null, fix: null, gain_w: null, gain_percent: null,
      sun: null, servo: null };
  }
  const gainW = round1(last.trk_power_w - last.fix_power_w);
  return {
    device_id: DEVICE, online: true, last_record_at: nowIso,
    ts: last.ts, night: last.night, uptime_s: last.localMin * 60, boot: last.boot,
    trk: { power_w: last.trk_power_w, v: last.trk_v, ma: last.trk_ma, wh: last.trk_wh },
    fix: { power_w: last.fix_power_w, v: last.fix_v, ma: last.fix_ma, wh: last.fix_wh },
    gain_w: gainW,
    gain_percent: last.fix_power_w >= 1 ? round1((last.trk_power_w - last.fix_power_w) / last.fix_power_w * 100) : null,
    sun: { az: last.sun_az, el: last.sun_el },
    servo: { az: last.servo_az, el: last.servo_el },
  };
}

function devicesObj() {
  const dates = recentLocalDates();
  let last = null, boot = 4, seq = 0;
  for (let i = dates.length - 1; i >= 0 && !last; i--) {
    const recs = dayRecords(dates[i].str, { full: false });
    if (recs.length) { last = recs[recs.length - 1]; seq = recs.length; }
  }
  return [{ device_id: DEVICE, online: !!last, last_record_at: new Date().toISOString(),
    last_boot: boot, last_seq: seq }];
}

function healthObj(from, to) {
  const dates = recentLocalDates().filter((x) => (!from || x.str >= from) && (!to || x.str <= to));
  const days = dates.map((x) => {
    const recs = dayRecords(x.str, { full: false });
    const complete = recs.filter((r) => !r.night && r.trk_ok === r.n && r.fix_ok === r.n).length;
    return { date: x.str, records: recs.length, expected: 1440,
      coverage_percent: recs.length ? round1(complete / recs.length * 100) : 0,
      ts_unknown: 0, boots: recs.length ? [4] : [] };
  });
  // basit kesinti listesi (gün içi büyük boşluklar)
  const gaps = [];
  dates.forEach((x) => {
    const recs = dayRecords(x.str, { full: false });
    for (let i = 1; i < recs.length; i++) {
      const miss = recs[i].localMin - recs[i - 1].localMin - 1;
      if (miss >= 8) gaps.push({ from: recs[i - 1].ts, to: recs[i].ts, missing_minutes: miss });
    }
  });
  return { device_id: DEVICE, days, gaps };
}

// ---------------- HTTP ----------------
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };
function sendJSON(res, obj, code) {
  const body = JSON.stringify(obj);
  res.writeHead(code || 200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Access-Control-Allow-Origin': '*',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}
function serveStatic(res, urlPath) {
  let rel = urlPath === '/' ? '/index.html' : urlPath;
  const file = path.join(__dirname, 'public', path.normalize(rel).replace(/^(\.\.[\/\\])+/, ''));
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' }); res.end('Bulunamadı'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

const server = http.createServer((req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const q = u.searchParams;
  const p = u.pathname;
  try {
    if (p === '/healthz') return sendJSON(res, { status: 'ok' });
    if (p === '/api/devices') return sendJSON(res, devicesObj());
    if (p === '/api/dashboard/status' || p === '/api/dashboard/latest') return sendJSON(res, statusObj());
    if (p === '/api/dashboard/series') {
      const tp = todayParts();
      const date = q.get('date') || localDateStr(tp.y, tp.mo, tp.d);
      const interval = Math.max(1, Math.min(60, Number(q.get('interval') || 5)));
      return sendJSON(res, seriesFor(date, interval));
    }
    if (p === '/api/dashboard/daily') {
      const dates = recentLocalDates();
      const from = q.get('from') || dates[0].str;
      const to = q.get('to') || dates[dates.length - 1].str;
      const out = dates.filter((x) => x.str >= from && x.str <= to)
        .map((x) => dailySummary(x.str)).filter(Boolean);
      return sendJSON(res, out);
    }
    if (p === '/api/dashboard/health') {
      return sendJSON(res, healthObj(q.get('from'), q.get('to')));
    }
    if (p.startsWith('/api/')) return sendJSON(res, { error: 'bilinmeyen uç nokta' }, 404);
    return serveStatic(res, p);
  } catch (e) {
    return sendJSON(res, { error: String(e && e.message || e) }, 500);
  }
});

server.listen(PORT, () => {
  console.log('Demo API + frontend:  http://localhost:' + PORT);
  console.log('(mock — gerçek backend değil; sözleşme birebir aynı)');
});
