# Backend API — Frontend İstekleri (v1)

> **Durum:** Taslak · Frontend → Backend · 2026-11-10
> Mevcut backend: `POST /api/records` (ingest) + `GET /api/dashboard/daily` (tek gün) + `GET /api/dashboard/status` (night/ts) + `GET /healthz`.
> Bu belge, dashboard için gereken **eklemeleri** tanımlar.

## Karar: ne saklanacak?

Volt/akım ve açılar (güneş + 2 servo) **saklanacak** — böylece canlı değerler, 3D ikizin
gerçekçi hareketi ve "takip hatası" grafikleri yapılabilir. Ana enerji/kazanç dashboard'u
bunlardan bağımsız, zaten mevcut veriyle çalışır.

---

## 1. Veri modeli — `minute_records`'a eklenecek kolonlar

Mevcut: `device_id, boot, seq, ts, night, n, trk_ok, fix_ok, trk_wh, fix_wh, angle_deg`.

| Yeni kolon | Tip | Açıklama |
|---|---|---|
| `trk_v` | real | Takip paneli gerilim (V) |
| `trk_ma` | real | Takip paneli akım (mA) |
| `fix_v` | real | Sabit panel gerilim (V) |
| `fix_ma` | real | Sabit panel akım (mA) |
| `sun_az` | real | Güneş azimut (derece) |
| `sun_el` | real | Güneş yükseklik (derece) |
| `servo_az` | real | Takip paneli azimut servosu (derece) |
| `servo_el` | real | Takip paneli eğim servosu (derece) |
| `received_at` | timestamptz DEFAULT now() | Sunucunun kaydı aldığı an (güvenilir "online/son görülme" için) — **önerilir** |
| `uptime_s` | integer | (opsiyonel) Cihaz açılıştan beri saniye |

**Notlar:**
- **Açılar yalnızca takip paneli için.** Sabit panel sabit 35°, hareket etmez → açı kolonu yok.
  Güneş açısı ortam verisidir, tek.
- **Güç için ayrı kolon gerekmez:** dakikalık `trk_wh × 60 = ortalama W`. İstenirse `trk_avg`/`fix_avg` eklenebilir.
- `angle_deg` → `sun_*` + `servo_*` ile değiştirilsin (geçiş süresince ikisi bir arada kalabilir).
- Bu yeni alanları **cihaz da göndermeli** ve ingest doğrulaması (`records.js`) kabul etmeli.
- Birimler: gerilim **V**, akım **mA**, güç **W**, açı **derece**, enerji **Wh**.

---

## 2. İstenen uçlar

Öncelik: **①** önce, **②** sonra, **③** en son.

### 2.1 `GET /api/dashboard/series?device_id=&date=YYYY-MM-DD`  ①  *(YENİ)*

Gün içi dakikalık seri. Gün sınırı `Europe/Istanbul`. Grafikleri besler:
güç eğrisi (takip vs sabit), enerji birikimi, açı/takip eğrisi, 3D "günü oynat".

```json
{
  "device_id": "panel-01",
  "date": "2026-11-09",
  "timezone": "Europe/Istanbul",
  "points": [
    {
      "ts": "2026-11-09T08:30:00Z", "night": false, "n": 60, "trk_ok": 60, "fix_ok": 60,
      "trk_wh": 0.42, "fix_wh": 0.31,
      "trk_v": 5.9, "trk_ma": 166.1, "fix_v": 5.7, "fix_ma": 152.7,
      "sun_az": 120.4, "sun_el": 18.7, "servo_az": 95.1, "servo_el": 150.2
    }
  ]
}
```
- İsteğe bağlı: `fields=` (kolon seçimi, ağ yükü için), `interval=` (seyreltme, ör. 5dk).

### 2.2 `GET /api/dashboard/daily?device_id=&from=YYYY-MM-DD&to=YYYY-MM-DD`  ①  *(aralık ekle)*

Mevcut tek-gün ucu **aralık** kabul etsin, gün dizisi dönsün. Trend + karşılaştırma besler.

```json
[
  {
    "date": "2026-11-07",
    "trk_wh": 11.84, "fix_wh": 9.77, "gain_wh": 2.07, "gain_percent": 21.2,
    "trk_peak_w": 83.5, "fix_peak_w": 67.9,
    "complete_minutes": 548, "total_minutes": 602, "coverage_percent": 91.0
  }
]
```
- `gain_percent`: `fix_wh = 0` ise `null`. Veri olmayan gün diziye eklenmez.

### 2.3 `GET /api/dashboard/status?device_id=` *(genişlet)*  ②

Mevcut `{night, ts}` → son kaydın tüm anlık değerleri + online. Canlı panel + 3D ikiz besler.

```json
{
  "device_id": "panel-01",
  "online": true,
  "last_record_at": "2026-11-09T11:45:00Z",
  "ts": "2026-11-09T11:45:00Z",
  "night": false, "uptime_s": 51840, "boot": 4,
  "trk": { "power_w": 77.2, "v": 6.12, "ma": 210.3, "wh": 1.29 },
  "fix": { "power_w": 63.7, "v": 5.87, "ma": 180.9, "wh": 1.06 },
  "gain_w": 13.5, "gain_percent": 21.2,
  "sun": { "az": 185.2, "el": 32.1 },
  "servo": { "az": 140.2, "el": 150.9 }
}
```
- `online`: `now − received_at < 3 dk`. Kayıt yoksa alanlar `null`.
- "Takip hatası"nı frontend türetir (güneş açısı − servo açısı).

### 2.4 `GET /api/devices`  ②  *(YENİ)*

Cihaz listesi — UI'da `device_id` gömülü kalmasın.

```json
[
  { "device_id": "panel-01", "online": true,
    "last_record_at": "2026-11-09T11:45:00Z", "last_boot": 4, "last_seq": 1523 }
]
```

### 2.5 `GET /api/dashboard/health?device_id=&from=&to=`  ③  *(YENİ)*

Veri kalitesi: kapsama, kesinti boşlukları, yeniden başlatmalar.

```json
{
  "device_id": "panel-01",
  "days": [ { "date": "2026-11-07", "records": 602, "expected": 1440,
              "coverage_percent": 41.8, "ts_unknown": 0, "boots": [4] } ],
  "gaps": [ { "from": "2026-11-05T22:10:00Z", "to": "2026-11-06T05:03:00Z", "missing_minutes": 413 } ]
}
```

---

## 3. Genel kurallar

- Birimler: güç **W**, gerilim **V**, akım **mA**, açı **derece**, enerji **Wh**.
- Gün sınırı: **`Europe/Istanbul`** (mevcut `/daily` zaten böyle).
- `online` eşiği: **3 dk**.
- `null` ihtimalleri ele alınmalı: `gain_percent`, `status` alanları (kayıt yoksa).
- CORS: **dev'de `*` yeterli**; prod'da frontend adresi deploy sonrası ayrıca verilecek.

## 4. Backend'e sorular

1. `angle_deg` şu an neyi tutuyor? `sun_*` + `servo_*` ayrımına nasıl geçeriz?
2. Yeni alanları (volt/akım/açılar) cihaz ne zaman göndermeye başlayabilir? (Gelene kadar o alanlar `null` dönebilir.)
