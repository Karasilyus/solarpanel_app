# Güneş Takip Sistemi — API Sözleşmesi (v1)

> **Durum:** Taslak · Frontend tarafından önerildi · Backend'in (Node.js + PostgreSQL) uygulaması için
> **Tarih:** 2026-11-09
> **Kaynak:** "Güneş Takip – Task Yapısı ve Veri Modeli" (@cihan, 2026-11-08)

Bu belge, frontend ile backend arasındaki **sözleşmedir**. Amaç: uçları ve yanıt
şekillerini erkenden kilitlemek; böylece frontend sahte (mock) veriyle çalışırken
backend gerçeğini yazar, iki taraf birbirini beklemez.

---

## 1. Sorumluluk dağılımı

| Katman | Sahibi | Kapsam |
|---|---|---|
| Firmware → kayıt gönderimi | @cihan (hazır) | Cihaz dakikada bir özet kayıt yolluyor |
| **Ingest** (cihaz → DB) | Backend | Kaydı alır, `(device_id, boot, seq)` ile tekilleştirir, yazar |
| **DB + Okuma API'si** | Backend | PostgreSQL + Node.js; bu belgedeki uçları yazar |
| **Sözleşme / şekil** | Frontend (bu belge) | Hangi uç, hangi parametre, hangi yanıt |
| **Görselleştirme** | Frontend | Canlı panel, günlük kazanç, eğriler, trend, 3D ikiz |

**Özet:** API'nin kodunu backend yazar; **sözleşmesini frontend sürüklüyor** (çünkü
grafiklerin neye ihtiyacı olduğunu frontend bilir). Uçlar frontend ihtiyacına göre
tasarlandı; backend fizibiliteyi gözden geçirip son hali birlikte kilitleriz.

---

## 2. Genel kurallar

- **Base URL:** `/api/v1`
- **Format:** JSON, UTF-8. İstek/yanıt gövdeleri `application/json`.
- **Zaman:**
  - Yanıtlarda zaman damgaları **ISO 8601 UTC** (`"2026-11-08T11:45:00Z"`) ve ayrıca
    ham epoch (`ts_epoch`) olarak döner.
  - **Gün sınırı `Europe/Istanbul` (UTC+3)**. Günlük agregasyon bu saat dilimine göre.
  - `ts` **null** olabilir (cihaz o an gerçek saati bilmiyordu). Bu kayıtlar zaman
    eksenine oturtulamaz; aralık sorgularından **dışlanır**, sağlık uçunda sayılır.
- **Birimler** (cihazdan geldiği gibi korunur):
  - `avg/min/max` → **güç, mW** (miliwatt)
  - `v` → **volt**, `ma` → **miliamper**
  - `*_mwh` → **o dakikanın enerjisi, mWh** (miliwatt-saat). Not: `mwh ≈ avg / 60`.
  - Günlük toplamlarda okunabilirlik için **Wh**'a çevrilir: `wh = Σ(mwh) / 1000`.
  - Açılar → **derece**.
- **Hata modeli:** HTTP durum kodu + gövde:
  ```json
  { "error": { "code": "bad_range", "message": "from, to'dan sonra olamaz" } }
  ```
  Kullanılan kodlar: `400 bad_request`, `404 not_found`, `416 range_too_large`,
  `429 rate_limited`, `500 internal`.
- **CORS:** Frontend origin'ine izin verilmeli (dev + prod).
- **Auth (okuma):** Faz 1'de basit (ör. `Authorization: Bearer <token>` veya oturum
  çerezi) — backend'in kararı. Sözleşme auth'tan bağımsız; başlık eklenince uçlar değişmez.
- **Sayfalama:** Büyük dönebilen uçlarda `limit` + `cursor` (opak). Aksi belirtilmedikçe
  sıralama `ts` artan.

---

## 3. Veri sözlüğü

Cihazın gönderdiği ham kayıt (firmware tarafından sabit):

```json
{
  "dev": "s3-7cdfa1b2c3d4", "seq": 1523, "boot": 4, "up": 51840,
  "ts": 1762603500, "n": 60, "night": 0,
  "trk": {"ok":60,"mwh":21.450,"avg":1287.0,"min":1201.3,"max":1340.2,"v":6.120,"ma":210.3},
  "fix": {"ok":60,"mwh":17.700,"avg":1062.0,"min":1010.5,"max":1105.8,"v":5.870,"ma":180.9},
  "sun": {"az":185.20,"el":32.10},
  "servo": {"az":140.20,"el":192.90}
}
```

| Cihaz alanı | DB kolonu | Tip | Açıklama |
|---|---|---|---|
| `dev` | `device_id` | text | Cihaz kimliği (MAC'ten) |
| `seq` | `seq` | bigint | Kayıt no, her kayıtta +1 |
| `boot` | `boot` | integer | Kaçıncı açılış |
| `up` | `uptime_s` | integer | Açılıştan beri saniye |
| `ts` | `ts` | timestamptz | Dakika başı (UTC). **0/yok → null** |
| `n` | `n` | smallint | O dakikadaki ölçüm sayısı (normalde 60) |
| `night` | `night` | boolean | Panel park konumundaysa true |
| `trk.*` | `trk_ok, trk_mwh, trk_avg, trk_min, trk_max, trk_v, trk_ma` | — | Takip paneli |
| `fix.*` | `fix_ok, fix_mwh, fix_avg, fix_min, fix_max, fix_v, fix_ma` | — | Sabit panel |
| `sun.az/el` | `sun_az, sun_el` | real | Güneş açıları (derece) |
| `servo.az/el` | `servo_az, servo_el` | real | Servoya giden komut (derece) |

`ok`: başarılı okuma sayısı · `trk`/`fix` karşılaştırmaya yalnızca **`ok = n`** olan
dakikalar katılır.

> **PK:** `(device_id, boot, seq)`. Aynı kayıt iki kez gelebilir → ingest'te tekilleştir.

---

## 4. Uçlar

### 4.0 `POST /api/v1/ingest` — cihaz → backend (bilgi; firmware'e göre sabit)

> Frontend bu ucu kullanmaz; şekli firmware belirlediği için sözleşmede tutuyoruz ki
> backend birebir uyumlu yazsın.

- **Gövde:** Tek seferde **en fazla 20** kaydın dizisi (yukarıdaki ham şekil).
- **Tekilleştirme:** `INSERT ... ON CONFLICT (device_id, boot, seq) DO NOTHING`.
- **Yanıt:** `200` → `{ "accepted": 18, "duplicates": 2 }`. Başarısızsa cihaz kaydı
  silmez, sonraki turda tekrar dener — yani ingest **idempotent** olmalı.
- Alan eşlemesi: `dev→device_id`, `up→uptime_s`, `night 0/1 → boolean`, `ts 0 → null`.

---

### 4.1 `GET /api/v1/devices` — cihaz listesi

Ekranlar için cihazların son durumu.

**Yanıt `200`:**
```json
[
  {
    "device_id": "s3-7cdfa1b2c3d4",
    "online": true,
    "last_record_at": "2026-11-08T11:45:00Z",
    "last_ts_epoch": 1762603500,
    "last_boot": 4,
    "last_seq": 1523,
    "last_uptime_s": 51840
  }
]
```

- `online`: son kaydın alınışından bu yana < **eşik** (öneri: 3 dk) ise `true`.
  `ts` bilinmiyorsa `received_at` kullanılır (bkz. §6 açık sorular).

---

### 4.2 `GET /api/v1/devices/{deviceId}/latest` — canlı panel

En güncel kayıt (en büyük `(boot, seq)`). Canlı panel bu ucu ~15–30 sn'de bir poll eder.

**Yanıt `200`:**
```json
{
  "device_id": "s3-7cdfa1b2c3d4",
  "boot": 4, "seq": 1523, "uptime_s": 51840,
  "ts": "2026-11-08T11:45:00Z", "ts_epoch": 1762603500, "ts_known": true,
  "n": 60, "night": false,
  "trk": {"ok":60,"mwh":21.450,"avg":1287.0,"min":1201.3,"max":1340.2,"v":6.120,"ma":210.3},
  "fix": {"ok":60,"mwh":17.700,"avg":1062.0,"min":1010.5,"max":1105.8,"v":5.870,"ma":180.9},
  "sun": {"az":185.20,"el":32.10},
  "servo": {"az":140.20,"el":192.90}
}
```

- Cihaz hiç kayıt göndermediyse `404 not_found`.
- **Not:** `sun` ve `servo` ham açılar. Aralarındaki "takip hatasını" frontend türetir;
  ancak `servo.el`'in güneş yüksekliğiyle **aynı eksen/çerçevede olup olmadığı** teyit
  edilmeli (bkz. §6). Bu yüzden API türetilmiş `tracking_error` döndürmez — ham verir.

---

### 4.3 `GET /api/v1/devices/{deviceId}/minutes` — gün içi ham kayıtlar

Gün içi eğriler (güç, açı, takip) için bir zaman aralığındaki dakikalık kayıtlar.

**Query:**

| Param | Zorunlu | Açıklama |
|---|---|---|
| `from`, `to` | evet | ISO 8601 veya epoch. `to` dahil değil. **Maks. aralık: 7 gün** → aşarsa `416` |
| `fields` | hayır | Virgülle kolon seçimi (ör. `trk_avg,fix_avg,sun_el,servo_el`); ağ yükünü düşürür |
| `limit` | hayır | Varsayılan 2000, maks 10000 |
| `cursor` | hayır | Sayfalama için opak imleç |

**Yanıt `200`:**
```json
{
  "data": [
    { "ts": "2026-11-08T08:30:00Z", "ts_epoch": 1762590600, "night": false,
      "trk": {"avg":980.2,"mwh":16.34,"v":5.9,"ma":166.1,"ok":60},
      "fix": {"avg":870.5,"mwh":14.51,"v":5.7,"ma":152.7,"ok":60},
      "sun": {"az":120.4,"el":18.7}, "servo": {"az":95.1,"el":150.2} }
  ],
  "next_cursor": null
}
```

- **`ts = null` kayıtlar bu uca dahil değildir** (zaman ekseni yok). Sayıları için §4.5.
- `fields` verilmezse §4.2'deki tam şekil döner.

---

### 4.4 `GET /api/v1/devices/{deviceId}/days` — günlük karşılaştırma (ana metrik)

Günlük takip-vs-sabit kazanç. **Agregasyon backend SQL'de** yapılır (frontend ham veri taramaz).

**Query:**

| Param | Zorunlu | Açıklama |
|---|---|---|
| `from`, `to` | evet | `YYYY-MM-DD` (Europe/Istanbul). İkisi de dahil |

**Yanıt `200`:**
```json
[
  {
    "date": "2026-11-07",
    "trk_wh": 11.84, "fix_wh": 9.77,
    "gain_wh": 2.07, "gain_pct": 21.2,
    "trk_peak_mw": 1392.0, "fix_peak_mw": 1131.0,
    "valid_minutes": 548, "total_minutes": 602, "coverage_pct": 91.0
  }
]
```

- `trk_wh` / `fix_wh`: **yalnızca geçerli dakikaların** enerji toplamı (Wh).
  Geçerli dakika = `trk_ok = n AND fix_ok = n AND NOT night AND ts IS NOT NULL`.
- `gain_wh = trk_wh - fix_wh` · `gain_pct = gain_wh / fix_wh * 100` (`fix_wh=0` → `null`).
- `valid_minutes`: karşılaştırmaya giren dakika · `total_minutes`: o gün tüm kayıt ·
  `coverage_pct = valid/total * 100`.
- Veri olmayan günler diziye **eklenmez** (frontend eksik günü kendi doldurur).

---

### 4.5 `GET /api/v1/devices/{deviceId}/health` — veri kalitesi / cihaz sağlığı

Kapsama, boşluklar (internet kesintisi), yeniden başlatmalar.

**Query:** `from`, `to` = `YYYY-MM-DD` (Europe/Istanbul).

**Yanıt `200`:**
```json
{
  "device_id": "s3-7cdfa1b2c3d4",
  "range": { "from": "2026-11-01", "to": "2026-11-08" },
  "days": [
    { "date": "2026-11-07", "records": 602, "expected": 1440,
      "coverage_pct": 41.8, "night_minutes": 790, "ts_unknown": 0, "boots": [4] }
  ],
  "gaps": [
    { "from": "2026-11-05T22:10:00Z", "to": "2026-11-06T05:03:00Z", "missing_minutes": 413 }
  ],
  "boots": [
    { "boot": 4, "first_seq": 1, "first_record_at": "2026-11-06T05:03:00Z" }
  ]
}
```

- `ts_unknown`: o gün saatsiz (ts=null) gelen kayıt sayısı.
- `gaps`: ardışık kayıtlar arası > 1 dk olan boşluklar (geç toplu gelen kayıtlar bunları
  sonradan kapatabilir — bu yüzden geçmiş günler değişebilir, frontend cache'i buna göre).

---

### 4.6 (Opsiyonel, Faz 2) `GET /api/v1/devices/{deviceId}/stream` — SSE

Canlı panel için gerçek-zaman. Cihaz dakikada bir yolladığı için **Faz 1'de polling yeterli**;
SSE sonraya bırakılabilir.

- `Content-Type: text/event-stream`, her yeni kayıtta `data: { ...§4.2 şekli }` push eder.

---

## 5. Agregasyon — backend referans SQL

`/days` için (gün sınırı Istanbul, yalnız geçerli dakikalar):

```sql
SELECT
  (ts AT TIME ZONE 'Europe/Istanbul')::date            AS date,
  round(sum(trk_mwh) / 1000.0, 2)                       AS trk_wh,
  round(sum(fix_mwh) / 1000.0, 2)                       AS fix_wh,
  round((sum(trk_mwh) - sum(fix_mwh)) / 1000.0, 2)      AS gain_wh,
  max(trk_max)                                          AS trk_peak_mw,
  max(fix_max)                                          AS fix_peak_mw,
  count(*)                                              AS valid_minutes
FROM minute_records
WHERE device_id = $1
  AND ts IS NOT NULL
  AND NOT night
  AND trk_ok = n AND fix_ok = n
  AND (ts AT TIME ZONE 'Europe/Istanbul')::date BETWEEN $2 AND $3
GROUP BY 1
ORDER BY 1;
```

`total_minutes` / `coverage_pct` için aynı gün kovasında filtresiz ikinci bir sayım
(veya `FILTER (WHERE ...)` ile tek sorguda) alınır.

---

## 6. Açık sorular / backend & @cihan'a notlar

1. **`servo.el` çerçevesi:** Örnekte `servo.el = 192.90°`, `sun.el = 32.10°`. Servo açıları
   güneş açılarıyla aynı eksende mi, yoksa mekanik eklem açısı mı? "Takip hatası" grafiği
   için bu eşlemenin netleşmesi gerekiyor. **API ham değeri verir; dönüşümü frontend yapar.**
2. **`received_at` kolonu:** Şemada yok. `online` durumu ve saatsiz (ts=null) kayıtların
   zaman çizelgesine yerleştirilmesi için `received_at timestamptz DEFAULT now()` eklenmesi
   çok işe yarar. Eklenmeli mi?
3. **`online` eşiği:** 3 dk öneri — uygun mu?
4. **Enerji tanımı:** `/days`'te `trk_wh/fix_wh` yalnız **geçerli dakikaların** toplamı
   (adil karşılaştırma). Ayrıca "o gün toplam hasat" (tüm dakikalar) istenirse ayrı alan ekleriz.
5. **Çoklu cihaz:** Şimdilik tek cihaz mı, birden çok mu? Uçlar `{deviceId}` ile çoklu cihaza hazır.
6. **Auth & rate limit:** Okuma API'si için yöntem (token/çerez) ve limit backend'in kararı.

---

## 7. Sürüm

- **v1 (taslak, 2026-11-09):** İlk sözleşme. Uçlar kilitlendikten sonra frontend mock
  sunucuyu (OpenAPI + Prism/MSW) bu belgeye göre kurar.
- Kırıcı değişiklik → `/api/v2`. Ekleme (yeni alan/uç) kırıcı sayılmaz.
