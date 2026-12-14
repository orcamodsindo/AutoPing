      (function () {
        "use strict";

        var TARGETS = {
          cloudflare: { name: "Cloudflare", url: "https://www.cloudflare.com/cdn-cgi/trace" },
          google:     { name: "Google",     url: "https://www.google.com/generate_204" },
          dns1111:    { name: "1.1.1.1",    url: "https://1.1.1.1/cdn-cgi/trace" },
          // File ringan resmi Telegram (±4 KB) — jauh lebih ringan dari homepage-nya,
          // tetap ke server telegram.org yang sama, tanpa bot token/API key.
          telegram:   { name: "Telegram",   url: "https://telegram.org/favicon.ico" },
          // discord.com/favicon.ico itu 404; endpoint gateway resmi ini cuma
          // ±35 byte JSON, tanpa token/API key/login. Terverifikasi HTTP 200.
          discord:    { name: "Discord",    url: "https://discord.com/api/v10/gateway" },
          // Favicon resmi meta.com (±5,5 KB, HTTP 200, redirect ke CDN Meta).
          meta:       { name: "Meta",       url: "https://www.meta.com/favicon.ico" },
          // Favicon resmi YouTube, cuma ±1,1 KB, HTTP 200, tanpa API key/login.
          youtube:    { name: "YouTube",    url: "https://www.youtube.com/favicon.ico" },
          // Favicon muse.ai, tanpa login/token. Fetch no-cors membaca respons
          // opaque, jadi latensinya tetap terukur apa pun status HTTP-nya.
          claude:     { name: "Muse.ai",  url: "https://muse.ai/favicon.ico" },
          // Favicon resmi github.com (±6,5 KB, terverifikasi HTTP 200), tanpa login/token.
          github:     { name: "GitHub",     url: "https://github.com/favicon.ico" },
          // vercel.com/favicon.ico itu ±15 KB — terlalu berat tiap detik.
          // robots.txt dari domain yang sama cuma ±0,8 KB, HTTP 200, tanpa login/token.
          vercel:     { name: "Vercel",     url: "https://vercel.com/robots.txt" },
          // Favicon resmi whatsapp.com, cuma ±3,6 KB, terverifikasi HTTP 200,
          // tanpa login/token/nomor HP. (web.whatsapp.com/favicon.ico ±33 KB, terlalu berat.)
          whatsapp:   { name: "WhatsApp",   url: "https://www.whatsapp.com/favicon.ico" },
          // supabase.com/favicon.ico itu 404; robots.txt dari domain yang sama
          // cuma ±0,1 KB (121 byte), terverifikasi HTTP 200, tanpa login/API key/project ref.
          supabase:   { name: "Supabase",   url: "https://supabase.com/robots.txt" }
        };
        var DIAG_KEYS = ["cloudflare", "telegram", "discord", "meta", "youtube", "claude", "github", "vercel", "whatsapp", "supabase"];
        var DIAG_COLORS = { cloudflare: "#0b8a9d", telegram: "#e07a1f", discord: "#5865f2", meta: "#d6336c", youtube: "#e62117", claude: "#9333ea", github: "#2ea043", vercel: "#64748b", whatsapp: "#00a884", supabase: "#3ecf8e" };
        var TIMEOUT_MS = 3000;
        var SPIKE_MS = 150;
        var HISTORY_MAX = 120;

        var state = {
          running: false,
          provider: "Axis Live.On",
          targetKey: "cloudflare",
          interval: 1000,
          timer: null,
          inFlight: null,        // AbortController ping yang sedang jalan
          history: [],           // {ms: number|null} null = timeout/gagal
          total: 0,
          ok: 0,
          failed: 0,
          spikes: 0,
          sum: 0,
          min: Infinity,
          max: 0,
          jitterSum: 0,
          jitterCount: 0,
          lastOk: null,
          log: [],               // lonjakan/timeout saja: {time, ms, target}
          allLog: [],            // SEMUA ping: {time, seq, ms, target, status}
          sessionStart: null,    // Date mulai sesi (untuk export)
          accumulatedMs: 0,      // durasi berjalan sebelum segmen sekarang
          segmentStart: null,    // performance.now() awal segmen berjalan
          gen: 0,                // naik tiap Stop/Reset; hasil ping lama dibuang
          diag: null             // mode diagnosa, lihat newDiag()
        };

        function newDiagStats() {
          return { total: 0, ok: 0, failed: 0, spikes: 0, sum: 0, min: Infinity, max: 0,
                   jitterSum: 0, jitterCount: 0, lastOk: null, values: [], history: [] };
        }
        function newDiag() {
          var d = { active: false, started: false, turn: "cloudflare" };
          DIAG_KEYS.forEach(function (k) { d[k] = newDiagStats(); });
          return d;
        }
        state.diag = newDiag();
        var DIAG_TARGET = 20;
        var DIAG_MIN = 10; // kesimpulan live keluar setelah segini ping per target (10 target = lama kalau nunggu 20)

        var $ = function (id) { return document.getElementById(id); };
        var bigPing = $("bigPing"), statusPill = $("statusPill"),
            liveBadge = $("liveBadge"), liveText = $("liveText"),
            toggleBtn = $("toggleBtn"), verdict = $("verdict");

        function pad(n) { return (n < 10 ? "0" : "") + n; }
        function clock(d) { return pad(d.getHours()) + ":" + pad(d.getMinutes()) + ":" + pad(d.getSeconds()); }
        function dateTime(d) {
          return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + clock(d);
        }
        function statusText(ms) {
          if (ms == null) return "Timeout";
          if (ms < 80) return "Lancar";
          if (ms <= 150) return "Agak lambat";
          return "Ngelag";
        }
        function fmtDur(ms) {
          var s = Math.floor(ms / 1000);
          var h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), sec = s % 60;
          return h > 0 ? h + ":" + pad(m) + ":" + pad(sec) : m + ":" + pad(sec);
        }
        function durationMs() {
          return state.accumulatedMs + (state.segmentStart != null ? performance.now() - state.segmentStart : 0);
        }
        function classify(ms) {
          if (ms == null) return "bad";
          if (ms < 80) return "good";
          if (ms <= 150) return "warn";
          return "bad";
        }

        /* ---------------- Ping ---------------- */
        function doPing() {
          if (!state.running) return;
          var gen = state.gen;
          var key = state.diag.active ? state.diag.turn : state.targetKey;
          var target = TARGETS[key];
          if (state.diag.active) $("targetName").textContent = target.name + " (diagnosa)";
          var url = target.url + "?_=" + Date.now() + "-" + Math.random().toString(36).slice(2);
          var ctrl = ("AbortController" in window) ? new AbortController() : null;
          state.inFlight = ctrl;
          var timedOut = false;
          var killer = setTimeout(function () {
            timedOut = true;
            if (ctrl) ctrl.abort();
          }, TIMEOUT_MS);
          var t0 = performance.now();

          fetch(url, {
            method: "GET",
            mode: "no-cors",
            cache: "no-store",
            credentials: "omit",
            signal: ctrl ? ctrl.signal : undefined
          }).then(function () {
            finish(Math.round(performance.now() - t0));
          }).catch(function () {
            // Abort karena timeout, atau jaringan benar-benar putus: dua-duanya gagal.
            // Abort karena user menekan Stop/Reset tidak dihitung (generasi berubah).
            if (gen !== state.gen) { clearTimeout(killer); return; }
            finish(null);
          });

          function finish(ms) {
            clearTimeout(killer);
            if (gen !== state.gen) return;
            if (state.inFlight === ctrl) state.inFlight = null;
            record(ms, target, key);
            if (!state.running) return;
            var elapsed = performance.now() - t0;
            var wait = Math.max(60, state.interval - elapsed);
            state.timer = setTimeout(doPing, wait);
          }
        }

        function record(ms, target, key) {
          state.total++;
          state.allLog.push({
            time: new Date(), seq: state.total, ms: ms,
            target: target.name, status: statusText(ms)
          });
          state.history.push({ ms: ms });
          if (state.history.length > HISTORY_MAX) state.history.shift();

          if (ms == null) {
            state.failed++;
            addLog(null, target);
          } else {
            state.ok++;
            state.sum += ms;
            if (ms < state.min) state.min = ms;
            if (ms > state.max) state.max = ms;
            if (state.lastOk != null) {
              state.jitterSum += Math.abs(ms - state.lastOk);
              state.jitterCount++;
            }
            state.lastOk = ms;
            if (ms > SPIKE_MS) {
              state.spikes++;
              addLog(ms, target);
            }
          }
          if (state.diag.active && DIAG_KEYS.indexOf(key) !== -1) {
            var d = state.diag[key];
            d.total++;
            d.history.push(ms);
            if (d.history.length > 60) d.history.shift();
            if (ms == null) {
              d.failed++;
            } else {
              d.ok++; d.sum += ms; d.values.push(ms);
              if (ms < d.min) d.min = ms;
              if (ms > d.max) d.max = ms;
              if (d.lastOk != null) { d.jitterSum += Math.abs(ms - d.lastOk); d.jitterCount++; }
              d.lastOk = ms;
              if (ms > SPIKE_MS) d.spikes++;
            }
            // Giliran berikutnya: target selanjutnya dalam putaran.
            state.diag.turn = DIAG_KEYS[(DIAG_KEYS.indexOf(key) + 1) % DIAG_KEYS.length];
            renderDiag();
          }
          render(ms);
        }

        function addLog(ms, target) {
          var entry = { time: new Date(), ms: ms, target: target.name };
          state.log.push(entry);
          if (state.log.length > 2000) state.log.shift();

          $("logEmpty").style.display = "none";
          var li = document.createElement("li");
          var left = document.createElement("span");
          left.innerHTML = '<span class="t"></span> <span class="tgt"></span>';
          left.querySelector(".t").textContent = clock(entry.time);
          left.querySelector(".tgt").textContent = "→ " + entry.target;
          var val = document.createElement("span");
          val.className = "val";
          val.textContent = ms == null ? "TIMEOUT" : ms + " ms";
          li.appendChild(left);
          li.appendChild(val);
          var list = $("logList");
          list.insertBefore(li, list.firstChild);
          while (list.children.length > 60) list.removeChild(list.lastChild);
          $("logCount").textContent = state.log.length + " kejadian";
        }

        /* ---------------- Render ---------------- */
        function render(lastMs) {
          var cls = classify(lastMs);
          if (lastMs == null) {
            bigPing.innerHTML = "✕<span class=\"unit\">timeout</span>";
            statusPill.textContent = "Timeout — tidak ada respons";
          } else {
            bigPing.innerHTML = lastMs + "<span class=\"unit\">ms</span>";
            statusPill.textContent =
              cls === "good" ? "Lancar" : cls === "warn" ? "Agak lambat" : "Ngelag";
          }
          bigPing.className = "big " + cls;
          statusPill.className = "status " + cls;

          var avg = state.ok ? Math.round(state.sum / state.ok) : null;
          var jitter = state.jitterCount ? Math.round(state.jitterSum / state.jitterCount) : null;
          var failPct = state.total ? Math.round((state.failed / state.total) * 1000) / 10 : 0;

          $("stAvg").innerHTML = avg == null ? "—" : avg + "<small> ms</small>";
          $("stMin").innerHTML = state.ok ? state.min + "<small> ms</small>" : "—";
          $("stMax").innerHTML = state.ok ? state.max + "<small> ms</small>" : "—";
          $("stJitter").innerHTML = jitter == null ? "—" : jitter + "<small> ms</small>";
          $("stFail").innerHTML = String(failPct).replace(".", ",") + "<small> %</small>";
          $("stSpike").textContent = state.spikes;
          $("stTotal").textContent = state.total;
          $("stDur").textContent = fmtDur(durationMs());
          $("statFail").className = "stat" + (state.failed > 0 ? " alert" : "");
          $("statSpike").className = "stat" + (state.spikes > 0 ? " alert" : "");

          renderVerdict(avg, failPct);
          drawGraph();
        }

        function renderVerdict(avg, failPct) {
          if (state.total < 10) {
            verdict.className = "verdict";
            verdict.textContent = "Mengumpulkan data… biarkan berjalan beberapa menit, terutama saat terasa ngelag, supaya polanya kelihatan.";
            return;
          }
          var spikePct = Math.round(((state.spikes + state.failed) / state.total) * 100);
          if (failPct >= 5 || spikePct >= 25) {
            verdict.className = "verdict bad";
            verdict.textContent = "Koneksi bermasalah: " + spikePct + "% ping di atas 150 ms / timeout" +
              (state.failed ? " (" + state.failed + "× timeout)" : "") +
              ". Ini layak dikomplain ke " + state.provider + " — save log.txt-nya sebagai bukti.";
          } else if (spikePct >= 8 || (avg != null && avg > 100)) {
            verdict.className = "verdict warn";
            verdict.textContent = "Koneksi tidak stabil: rata-rata " + avg + " ms dengan " + state.spikes +
              " lonjakan di atas 150 ms. Terus pantau saat jam sibuk; kalau berulang, log ini cukup kuat buat komplain.";
          } else {
            verdict.className = "verdict good";
            verdict.textContent = "Sejauh ini koneksi sehat: rata-rata " + avg + " ms, " +
              (state.spikes === 0 && state.failed === 0 ? "tanpa lonjakan" : "hanya " + state.spikes + " lonjakan" + (state.failed ? " dan " + state.failed + " timeout" : "")) +
              ". Kalau lag hanya muncul di jam tertentu, jalankan lagi di jam itu.";
          }
        }

        /* ---------------- Grafik ---------------- */
        var canvas = $("graph"), ctx = canvas.getContext("2d");
        function cssVar(name) {
          return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
        }
        function drawGraph() {
          var dpr = window.devicePixelRatio || 1;
          var w = canvas.clientWidth, h = canvas.clientHeight;
          if (!w || !h) return;
          if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
            canvas.width = Math.round(w * dpr);
            canvas.height = Math.round(h * dpr);
          }
          ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
          ctx.clearRect(0, 0, w, h);

          var padL = 44, padR = 10, padT = 12, padB = 8;
          var plotW = w - padL - padR, plotH = h - padT - padB;
          var data = state.history;
          var peak = 200;
          for (var i = 0; i < data.length; i++) {
            if (data[i].ms != null && data[i].ms > peak) peak = data[i].ms;
          }
          var yMax = Math.ceil(peak * 1.15 / 50) * 50;
          function X(idx) { return padL + (HISTORY_MAX <= 1 ? 0 : (idx / (HISTORY_MAX - 1)) * plotW); }
          function Y(ms) { return padT + plotH - (Math.min(ms, yMax) / yMax) * plotH; }

          ctx.font = '11px "IBM Plex Mono", monospace';
          ctx.textBaseline = "middle";

          // Garis acuan 80 & 150 ms + label sumbu
          [80, 150].forEach(function (ref) {
            if (ref > yMax) return;
            var y = Y(ref);
            ctx.strokeStyle = ref === 150 ? cssVar("--bad") : cssVar("--graph-grid");
            ctx.globalAlpha = ref === 150 ? 0.65 : 1;
            ctx.setLineDash(ref === 150 ? [5, 4] : []);
            ctx.lineWidth = 1;
            ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(padL + plotW, y); ctx.stroke();
            ctx.setLineDash([]);
            ctx.globalAlpha = 1;
            ctx.fillStyle = ref === 150 ? cssVar("--bad") : cssVar("--muted");
            ctx.textAlign = "right";
            ctx.fillText(ref + "", padL - 6, y);
          });
          ctx.fillStyle = cssVar("--muted");
          ctx.textAlign = "right";
          ctx.fillText(yMax + "", padL - 6, padT + 2);
          ctx.fillText("0", padL - 6, padT + plotH);

          if (!data.length) {
            ctx.fillStyle = cssVar("--muted");
            ctx.textAlign = "center";
            ctx.font = '13px "Archivo", sans-serif';
            ctx.fillText("Menunggu ping pertama…", padL + plotW / 2, padT + plotH / 2);
            return;
          }

          // Titik-titik digambar rata kanan: ping terbaru di tepi kanan.
          var offset = HISTORY_MAX - data.length;
          var line = cssVar("--graph-line");

          // Isi area bawah garis
          ctx.beginPath();
          var started = false, lastX = 0;
          data.forEach(function (p, idx) {
            if (p.ms == null) return;
            var x = X(offset + idx), y = Y(p.ms);
            if (!started) { ctx.moveTo(x, padT + plotH); ctx.lineTo(x, y); started = true; }
            else ctx.lineTo(x, y);
            lastX = x;
          });
          if (started) {
            ctx.lineTo(lastX, padT + plotH);
            ctx.closePath();
            ctx.fillStyle = cssVar("--graph-fill");
            ctx.fill();
          }

          // Garis utama (putus di timeout)
          ctx.strokeStyle = line;
          ctx.lineWidth = 2;
          ctx.lineJoin = "round";
          ctx.beginPath();
          var pen = false;
          data.forEach(function (p, idx) {
            if (p.ms == null) { pen = false; return; }
            var x = X(offset + idx), y = Y(p.ms);
            if (!pen) { ctx.moveTo(x, y); pen = true; } else ctx.lineTo(x, y);
          });
          ctx.stroke();

          // Penanda lonjakan & timeout
          data.forEach(function (p, idx) {
            var x = X(offset + idx);
            if (p.ms == null) {
              var y = padT + 7;
              ctx.strokeStyle = cssVar("--bad");
              ctx.lineWidth = 2;
              ctx.beginPath();
              ctx.moveTo(x - 4, y - 4); ctx.lineTo(x + 4, y + 4);
              ctx.moveTo(x + 4, y - 4); ctx.lineTo(x - 4, y + 4);
              ctx.stroke();
            } else if (p.ms > SPIKE_MS) {
              ctx.fillStyle = cssVar("--bad");
              ctx.beginPath();
              ctx.arc(x, Y(p.ms), 3.5, 0, Math.PI * 2);
              ctx.fill();
            }
          });

          // Titik terakhir
          var last = data[data.length - 1];
          if (last.ms != null) {
            ctx.fillStyle = line;
            ctx.beginPath();
            ctx.arc(X(HISTORY_MAX - 1), Y(last.ms), 4.5, 0, Math.PI * 2);
            ctx.fill();
            ctx.strokeStyle = cssVar("--surface");
            ctx.lineWidth = 2;
            ctx.stroke();
          }
        }

        /* ---------------- Mode Diagnosa ---------------- */
        function median(values) {
          if (!values.length) return null;
          var s = values.slice().sort(function (a, b) { return a - b; });
          var mid = Math.floor(s.length / 2);
          return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
        }
        function diagSummary(d) {
          return {
            total: d.total,
            avg: d.ok ? Math.round(d.sum / d.ok) : null,
            median: median(d.values),
            min: d.ok ? d.min : null,
            max: d.ok ? d.max : null,
            jitter: d.jitterCount ? Math.round(d.jitterSum / d.jitterCount) : null,
            failPct: d.total ? Math.round((d.failed / d.total) * 1000) / 10 : 0,
            failed: d.failed, spikes: d.spikes
          };
        }
        function diagConclusion() {
          var sums = {};
          DIAG_KEYS.forEach(function (k) { sums[k] = diagSummary(state.diag[k]); });
          var cf = sums.cloudflare;
          var svcKeys = DIAG_KEYS.slice(1);
          var ready = DIAG_KEYS.every(function (k) { return sums[k].total >= DIAG_MIN; });
          function svcBad(sm) {
            return sm.median == null || sm.median > 300 || sm.failPct >= 20 ||
              (cf.median != null && sm.median != null && sm.median > cf.median * 3 && sm.median > 200);
          }
          var cfBad = cf.median == null || cf.median > 150 || cf.failPct >= 20;
          // Kesimpulan per layanan
          var services = svcKeys.map(function (k) {
            var sm = sums[k], name = TARGETS[k].name;
            var med = sm.median == null ? "timeout terus" : "median " + sm.median + " ms";
            if (!ready) return { key: k, name: name, cls: "warn",
              text: name + ": mengumpulkan data (" + sm.total + "/" + DIAG_MIN + " ping)…" };
            if (cfBad) return { key: k, name: name, cls: "bad",
              text: name + ": ikut kena (" + med + ") — sumbernya jaringan " + state.provider + ", bukan " + name + " saja." };
            if (svcBad(sm)) return { key: k, name: name, cls: "bad",
              text: name + ": routing " + state.provider + " ke " + name + " jelek (" + med +
                (sm.failed ? ", " + sm.failed + "× timeout" : "") + "), padahal Cloudflare sehat." };
            if (sm.median > 200 || sm.spikes >= 5) return { key: k, name: name, cls: "warn",
              text: name + ": agak lambat/kurang stabil (" + med + ", " + sm.spikes + " lonjakan) — pantau terus." };
            return { key: k, name: name, cls: "good",
              text: name + ": sehat (" + med + ")." };
          });
          if (!ready) {
            return { cls: "", services: services,
              title: "Mengumpulkan data… kesimpulan keluar setelah " + DIAG_MIN + " ping per target, makin akurat sampai " + DIAG_TARGET + " ping per target.",
              advice: "Biarkan berjalan — jangan ganti target manual dulu. Sekarang " +
                DIAG_KEYS.map(function (k) { return TARGETS[k].name + " " + sums[k].total + "/" + DIAG_TARGET; }).join(", ") + "." };
          }
          if (cfBad) {
            return { cls: "bad", services: services,
              title: "Masalahnya di jaringan " + state.provider + " / lokasi kamu — bukan di satu layanan saja. Cloudflare pun " +
                (cf.median == null ? "timeout terus" : "median " + cf.median + " ms") +
                (cf.failed ? " (" + cf.failed + "× timeout)" : "") + ".",
              advice: "Coba: mode pesawat 10 detik lalu matikan, pindah dekat jendela / keluar ruangan, kunci jaringan ke 4G saja. Kalau tetap begini, Save log.txt lalu komplain ke " + state.provider + " pakai log itu sebagai bukti." };
          }
          var badNames = services.filter(function (x) { return x.cls === "bad"; })
                                 .map(function (x) { return x.name; });
          if (badNames.length) {
            return { cls: "warn", services: services,
              title: "Jaringan lokal kamu sehat (Cloudflare median " + cf.median + " ms), tapi routing " + state.provider +
                " ke " + badNames.join(", ") + " yang jelek.",
              advice: "Ini bukan salah HP kamu. Coba mode pesawat sebentar untuk dapat jalur baru, atau ganti APN/DNS. Kalau berulang, log diagnosa ini bukti kuat buat komplain soal routing ke " + badNames.join(", ") + "." };
          }
          var warnNames = services.filter(function (x) { return x.cls === "warn"; })
                                  .map(function (x) { return x.name; });
          if (cf.median < 100 && !warnNames.length) {
            return { cls: "good", services: services,
              title: "Koneksi lagi sehat: Cloudflare median " + cf.median + " ms; Telegram, Discord, Meta, YouTube, Muse.ai, GitHub, Vercel, WhatsApp, dan Supabase semuanya wajar (servernya di luar negeri).",
              advice: "Kalau lag hanya muncul di jam sibuk, jalankan diagnosa lagi di jam itu supaya masalahnya tertangkap." };
          }
          return { cls: "warn", services: services,
            title: "Koneksi kurang stabil: Cloudflare median " + (cf.median == null ? "—" : cf.median + " ms") +
              (warnNames.length ? "; yang agak lambat: " + warnNames.join(", ") : "") + ".",
            advice: "Biarkan diagnosa lanjut beberapa menit lagi, terutama saat terasa ngelag, lalu Save log.txt untuk bukti." };
        }
        function diagRows(d) {
          var s = diagSummary(d);
          function v(x, unit) { return x == null ? "—" : x + (unit || ""); }
          var rows = [
            ["Jumlah ping", s.total],
            ["Rata-rata", v(s.avg, " ms")],
            ["Median", v(s.median, " ms")],
            ["Tercepat", v(s.min, " ms")],
            ["Terlambat", v(s.max, " ms")],
            ["Jitter", v(s.jitter, " ms")],
            ["Timeout", String(s.failPct).replace(".", ",") + " % (" + s.failed + "×)"],
            ["Lonjakan >150 ms", s.spikes]
          ];
          return rows.map(function (r) {
            return '<div class="diag-row"><span>' + r[0] + '</span><b>' + r[1] + "</b></div>";
          }).join("");
        }
        function renderDiag() {
          var done = 0, allReady = true, minReady = true;
          DIAG_KEYS.forEach(function (k) {
            done += Math.min(state.diag[k].total, DIAG_TARGET);
            if (state.diag[k].total < DIAG_TARGET) allReady = false;
            if (state.diag[k].total < DIAG_MIN) minReady = false;
          });
          $("diagProgress").firstChild.textContent =
            DIAG_KEYS.map(function (k) {
              return TARGETS[k].name + " " + Math.min(state.diag[k].total, DIAG_TARGET) + "/" + DIAG_TARGET;
            }).join(" • ") + (allReady ? " ✓ cukup — kesimpulan diperbarui live" : minReady ? " ✓ kesimpulan awal keluar — lanjut sampai " + DIAG_TARGET + "/target biar makin akurat" : "");
          $("diagFill").style.width = Math.round((done / (DIAG_TARGET * DIAG_KEYS.length)) * 100) + "%";
          var c = diagConclusion();
          var el = $("diagConclusion");
          el.className = "diag-conclusion" + (c.cls ? " " + c.cls : "");
          el.innerHTML = "";
          el.appendChild(document.createTextNode(c.title));
          var small = document.createElement("small");
          small.textContent = c.advice;
          el.appendChild(small);
          var svcList = $("diagServices");
          svcList.innerHTML = "";
          c.services.forEach(function (svc) {
            var li = document.createElement("li");
            var dot = document.createElement("i");
            dot.style.background = DIAG_COLORS[svc.key];
            var span = document.createElement("span");
            span.className = "svc-" + svc.cls;
            span.textContent = svc.text;
            li.appendChild(dot); li.appendChild(span);
            svcList.appendChild(li);
          });
          $("diagCf").innerHTML = diagRows(state.diag.cloudflare);
          $("diagTg").innerHTML = diagRows(state.diag.telegram);
          $("diagDc").innerHTML = diagRows(state.diag.discord);
          $("diagMt").innerHTML = diagRows(state.diag.meta);
          $("diagYt").innerHTML = diagRows(state.diag.youtube);
          $("diagMu").innerHTML = diagRows(state.diag.claude);
          $("diagGh").innerHTML = diagRows(state.diag.github);
          $("diagVc").innerHTML = diagRows(state.diag.vercel);
          $("diagWa").innerHTML = diagRows(state.diag.whatsapp);
          $("diagSb").innerHTML = diagRows(state.diag.supabase);
          drawDiagGraph();
        }
        function drawDiagGraph() {
          var cvs = $("diagGraph");
          if (!cvs || !$("diagPanel").classList.contains("show")) return;
          var g = cvs.getContext("2d");
          var dpr = window.devicePixelRatio || 1;
          var w = cvs.clientWidth, h = cvs.clientHeight;
          if (!w || !h) return;
          if (cvs.width !== Math.round(w * dpr) || cvs.height !== Math.round(h * dpr)) {
            cvs.width = Math.round(w * dpr); cvs.height = Math.round(h * dpr);
          }
          g.setTransform(dpr, 0, 0, dpr, 0, 0);
          g.clearRect(0, 0, w, h);
          var padL = 44, padR = 10, padT = 12, padB = 8;
          var plotW = w - padL - padR, plotH = h - padT - padB;
          var series = DIAG_KEYS.map(function (k) {
            return { data: state.diag[k].history, color: DIAG_COLORS[k] };
          });
          var peak = 200, maxLen = 1;
          series.forEach(function (s) {
            maxLen = Math.max(maxLen, s.data.length);
            s.data.forEach(function (ms) { if (ms != null && ms > peak) peak = ms; });
          });
          var yMax = Math.ceil(peak * 1.15 / 50) * 50;
          function X(i) { return padL + (maxLen <= 1 ? plotW : (i / (maxLen - 1)) * plotW); }
          function Y(ms) { return padT + plotH - (Math.min(ms, yMax) / yMax) * plotH; }
          g.font = '11px "IBM Plex Mono", monospace';
          g.textBaseline = "middle"; g.textAlign = "right";
          [80, 150].forEach(function (ref) {
            if (ref > yMax) return;
            g.strokeStyle = ref === 150 ? cssVar("--bad") : cssVar("--graph-grid");
            g.globalAlpha = ref === 150 ? 0.65 : 1;
            g.setLineDash(ref === 150 ? [5, 4] : []);
            g.beginPath(); g.moveTo(padL, Y(ref)); g.lineTo(padL + plotW, Y(ref)); g.stroke();
            g.setLineDash([]); g.globalAlpha = 1;
            g.fillStyle = ref === 150 ? cssVar("--bad") : cssVar("--muted");
            g.fillText(ref + "", padL - 6, Y(ref));
          });
          g.fillStyle = cssVar("--muted");
          g.fillText(yMax + "", padL - 6, padT + 2);
          g.fillText("0", padL - 6, padT + plotH);
          if (!DIAG_KEYS.some(function (k) { return state.diag[k].total; })) {
            g.textAlign = "center"; g.font = '13px "Archivo", sans-serif';
            g.fillText("Menunggu ping diagnosa pertama…", padL + plotW / 2, padT + plotH / 2);
            return;
          }
          series.forEach(function (s) {
            g.strokeStyle = s.color; g.lineWidth = 2; g.lineJoin = "round";
            g.beginPath();
            var pen = false;
            s.data.forEach(function (ms, i) {
              if (ms == null) { pen = false; return; }
              if (!pen) { g.moveTo(X(i), Y(ms)); pen = true; } else g.lineTo(X(i), Y(ms));
            });
            g.stroke();
            s.data.forEach(function (ms, i) {
              if (ms == null) {
                var x = X(i), y = padT + 7;
                g.strokeStyle = cssVar("--bad"); g.lineWidth = 2;
                g.beginPath();
                g.moveTo(x - 4, y - 4); g.lineTo(x + 4, y + 4);
                g.moveTo(x + 4, y - 4); g.lineTo(x - 4, y + 4);
                g.stroke();
              } else {
                g.fillStyle = s.color;
                g.beginPath(); g.arc(X(i), Y(ms), 3, 0, Math.PI * 2); g.fill();
              }
            });
          });
        }
        function setDiag(on) {
          state.diag.active = on;
          var btn = $("diagBtn");
          btn.setAttribute("aria-pressed", on ? "true" : "false");
          btn.innerHTML = on ? "■ &nbsp;Stop Diagnosa — kembali ke ping biasa"
                             : "🩺 &nbsp;Mode Diagnosa: Cloudflare vs Telegram, Discord, Meta, YouTube, Muse.ai, GitHub, Vercel, WhatsApp &amp; Supabase";
          if (on) {
            renderQuick(null);
            state.diag.started = true;
            state.diag.turn = "cloudflare";
            $("diagPanel").classList.add("show");
            renderDiag();
            if (!state.running) start();
            else if (!state.inFlight && state.timer) {
              clearTimeout(state.timer); state.timer = null; doPing();
            }
          } else {
            $("targetName").textContent = TARGETS[state.targetKey].name;
            renderQuick(state.targetKey);
          }
        }
        $("diagBtn").addEventListener("click", function () {
          if (state.diag.active) { setDiag(false); return; }
          // Mulai diagnosa baru dari nol supaya perbandingannya bersih.
          state.diag = newDiag();
          setDiag(true);
        });

        /* ---------------- Start / Stop / Reset ---------------- */
        function start() {
          if (state.running) return;
          state.running = true;
          if (!state.sessionStart) state.sessionStart = new Date();
          state.segmentStart = performance.now();
          toggleBtn.innerHTML = "■ &nbsp;Stop";
          toggleBtn.classList.remove("stopped");
          liveBadge.classList.add("on");
          liveText.textContent = "Berjalan";
          doPing();
        }
        function stop() {
          if (!state.running) return;
          state.running = false;
          state.gen++;
          state.accumulatedMs = durationMs();
          state.segmentStart = null;
          if (state.timer) { clearTimeout(state.timer); state.timer = null; }
          if (state.inFlight) { try { state.inFlight.abort(); } catch (e) {} state.inFlight = null; }
          toggleBtn.innerHTML = "▶ &nbsp;Mulai";
          toggleBtn.classList.add("stopped");
          liveBadge.classList.remove("on");
          liveText.textContent = "Berhenti";
          statusPill.textContent = "Dihentikan — tekan Mulai untuk lanjut";
          statusPill.className = "status idle";
          $("stDur").textContent = fmtDur(durationMs());
        }
        function reset() {
          var wasRunning = state.running;
          state.gen++;
          if (state.timer) { clearTimeout(state.timer); state.timer = null; }
          if (state.inFlight) { try { state.inFlight.abort(); } catch (e) {} state.inFlight = null; }
          state.history = []; state.total = 0; state.ok = 0; state.failed = 0;
          state.spikes = 0; state.sum = 0; state.min = Infinity; state.max = 0;
          state.jitterSum = 0; state.jitterCount = 0; state.lastOk = null;
          state.log = []; state.allLog = []; state.accumulatedMs = 0;
          var diagWasActive = state.diag.active;
          state.diag = newDiag();
          if (diagWasActive) { state.diag.active = true; state.diag.started = true; renderDiag(); }
          else $("diagPanel").classList.remove("show");
          $("saveConfirm").className = "save-confirm";
          $("saveConfirm").textContent = "";
          state.sessionStart = wasRunning ? new Date() : null;
          state.segmentStart = wasRunning ? performance.now() : null;
          $("logList").innerHTML = "";
          $("logEmpty").style.display = "";
          $("logCount").textContent = "0 kejadian";
          bigPing.innerHTML = "—<span class=\"unit\">ms</span>";
          bigPing.className = "big idle";
          statusPill.textContent = wasRunning ? "Mengukur…" : "Dihentikan — tekan Mulai untuk lanjut";
          statusPill.className = "status idle";
          $("stAvg").textContent = "—"; $("stMin").textContent = "—";
          $("stMax").textContent = "—"; $("stJitter").textContent = "—";
          $("stFail").innerHTML = "0<small> %</small>";
          $("stSpike").textContent = "0"; $("stTotal").textContent = "0";
          $("stDur").textContent = "0:00";
          $("statFail").className = "stat"; $("statSpike").className = "stat";
          verdict.className = "verdict";
          verdict.textContent = "Mengumpulkan data… biarkan berjalan beberapa menit, terutama saat terasa ngelag, supaya polanya kelihatan.";
          drawGraph();
          if (wasRunning) doPing();
        }

        toggleBtn.addEventListener("click", function () {
          state.running ? stop() : start();
        });
        $("resetBtn").addEventListener("click", reset);

        /* ---------------- Pilihan target & interval ---------------- */
        function segWire(id, attr, apply) {
          var seg = $(id);
          seg.addEventListener("click", function (e) {
            var btn = e.target.closest("button");
            if (!btn) return;
            Array.prototype.forEach.call(seg.querySelectorAll("button"), function (b) {
              b.setAttribute("aria-pressed", b === btn ? "true" : "false");
            });
            apply(btn.getAttribute(attr));
          });
        }
        function renderQuick(activeKey) {
          Array.prototype.forEach.call(document.querySelectorAll(".quick-btn"), function (b) {
            var active = b.getAttribute("data-quick") === activeKey;
            b.setAttribute("aria-pressed", active ? "true" : "false");
            b.querySelector(".qb-label").textContent =
              "Ping " + TARGETS[b.getAttribute("data-quick")].name + (active ? ": AKTIF" : "");
          });
        }
        function setTarget(key, immediate) {
          if (state.diag.active) setDiag(false);
          state.targetKey = key;
          $("targetName").textContent = TARGETS[key].name;
          Array.prototype.forEach.call($("targetSeg").querySelectorAll("button"), function (b) {
            b.setAttribute("aria-pressed", b.getAttribute("data-target") === key ? "true" : "false");
          });
          renderQuick(key);
          if (immediate) {
            if (!state.running) start();
            else if (!state.inFlight && state.timer) {
              // Sedang menunggu interval: ping sekarang juga ke target baru.
              // Kalau ping sedang jalan, ping berikutnya otomatis ke target baru.
              clearTimeout(state.timer);
              state.timer = null;
              doPing();
            }
          }
        }
        segWire("targetSeg", "data-target", function (key) {
          setTarget(key, false);
        });
        Array.prototype.forEach.call(document.querySelectorAll(".quick-btn"), function (b) {
          b.addEventListener("click", function () {
            setTarget(b.getAttribute("data-quick"), true);
          });
        });
        segWire("intervalSeg", "data-interval", function (ms) {
          state.interval = parseInt(ms, 10);
        });
        $("providerSel").addEventListener("change", function (e) {
          state.provider = e.target.value;
          $("providerName").textContent = state.provider;
          renderApn(state.provider);
        });

        /* ---------------- Wake Lock ---------------- */
        var wakeBtn = $("wakeBtn"), wakeHint = $("wakeHint");
        var wakeLock = null, wakeWanted = false;
        if (!("wakeLock" in navigator)) {
          wakeBtn.disabled = true;
          wakeHint.textContent = "Browser ini tidak mendukung Wake Lock, jadi layar tidak bisa ditahan tetap nyala dari halaman ini. Naikkan batas waktu layar mati di pengaturan HP selama pemantauan.";
        } else {
          wakeBtn.addEventListener("click", function () {
            wakeWanted = !wakeWanted;
            if (wakeWanted) acquireWake();
            else releaseWake();
          });
          document.addEventListener("visibilitychange", function () {
            if (wakeWanted && document.visibilityState === "visible" && !wakeLock) acquireWake();
          });
        }
        function acquireWake() {
          navigator.wakeLock.request("screen").then(function (lock) {
            wakeLock = lock;
            wakeBtn.setAttribute("aria-pressed", "true");
            wakeBtn.innerHTML = "☀ &nbsp;Layar tetap nyala: AKTIF";
            lock.addEventListener("release", function () {
              wakeLock = null;
              if (!wakeWanted) {
                wakeBtn.setAttribute("aria-pressed", "false");
                wakeBtn.innerHTML = "☀ &nbsp;Layar tetap nyala";
              }
            });
          }).catch(function () {
            wakeWanted = false;
            wakeBtn.setAttribute("aria-pressed", "false");
            wakeHint.textContent = "Wake Lock ditolak browser. Coba lagi, atau naikkan batas waktu layar mati di pengaturan HP.";
          });
        }
        function releaseWake() {
          wakeBtn.setAttribute("aria-pressed", "false");
          wakeBtn.innerHTML = "☀ &nbsp;Layar tetap nyala";
          if (wakeLock) { wakeLock.release().catch(function () {}); wakeLock = null; }
        }

        /* ---------------- Panduan APN per provider ---------------- */
        // APN resmi dari situs operator masing-masing (bukan APN blog "gaming/anti lemot").
        var APN_GUIDES = {
          "Axis Live.On": { type: "mobile", nama: "Live.On / AXIS Internet", apn: "internet", sim: "SIM Axis",
            source: "https://www.axis.co.id/bantuan/internet/cara-atasi-masalah-jaringan", sourceLabel: "axis.co.id/bantuan/internet/cara-atasi-masalah-jaringan",
            operator: "AXIS", complaint: "chat <b>Maya</b> di aplikasi AXISnet atau telepon <b>838</b>, sekalian sebutkan alamat lengkap area yang terkendala" },
          "Telkomsel": { type: "mobile", nama: "Telkomsel Internet", apn: "internet", sim: "SIM Telkomsel",
            source: "https://www.telkomsel.com/support/unable-to-connect-to-the-internet", sourceLabel: "telkomsel.com/support/unable-to-connect-to-the-internet",
            operator: "Telkomsel" },
          "XL": { type: "mobile", nama: "XL Internet", apn: "internet", sim: "SIM XL",
            source: "https://prioritas.xl.co.id/news/cara-setting-apn", sourceLabel: "prioritas.xl.co.id/news/cara-setting-apn",
            operator: "XL" },
          "Indosat IM3": { type: "mobile", nama: "Indosat Internet", apn: "Indosatgprs", sim: "SIM Indosat IM3",
            source: "https://care.im3.id/s/article/Tips-Internetan-Lancar", sourceLabel: "care.im3.id/s/article/Tips-Internetan-Lancar",
            operator: "Indosat IM3" },
          "Tri (3)": { type: "mobile", nama: "Tri Internet", apn: "3data", apnAlt: "3gprs", sim: "SIM Tri (3)",
            source: "https://care.tri.co.id/s/article/Why-Can-t-I-Use-My-Data-Package", sourceLabel: "care.tri.co.id/s/article/Why-Can-t-I-Use-My-Data-Package",
            operator: "Tri (3)" },
          "Smartfren": { type: "mobile", nama: "Smartfren4G", apn: "smartfren4g", sim: "SIM Smartfren",
            source: "https://smartfren.com/en/explore/product", sourceLabel: "smartfren.com/en/explore/product",
            operator: "Smartfren" },
          "by.U": { type: "mobile", nama: "by.U", apn: "byu", sim: "SIM by.U",
            source: "https://www.byu.id/v2/blog/detail/setting-apn-byu-biar-sinyal-stabil", sourceLabel: "byu.id/v2/blog/detail/setting-apn-byu-biar-sinyal-stabil",
            operator: "by.U" },
          "IndiHome": { type: "fiber" },
          "Biznet": { type: "fiber" },
          "MyRepublic": { type: "fiber" },
          "First Media": { type: "fiber" },
          "Lainnya": { type: "generic", nama: "Internet", apn: "internet", sim: "SIM provider kamu", operator: "operator kamu" }
        };

        function apnRows(guide, provider) {
          if (guide.type === "fiber") {
            return [
              ["Jaringan", "WiFi 5GHz, atau kabel LAN langsung ke router/modem", false],
              ["Posisi", "Dekatkan HP/laptop ke router, hindari tembok tebal & lantai berbeda", false],
              ["DNS utama", "1.1.1.1", true],
              ["DNS cadangan", "8.8.8.8", true],
              ["Private DNS (Android)", "one.one.one.one", true],
              ["Restart modem/ONT", "Cabut listrik 1 menit, colok lagi, tunggu lampu internet stabil", false]
            ];
          }
          var apnVal = guide.apnAlt ? guide.apn + " (alternatif resmi: " + guide.apnAlt + ")" : guide.apn;
          return [
            ["Nama", guide.nama, false],
            ["APN", apnVal, true],
            ["Username & Password", "kosongkan", false],
            ["Proxy & Port", "kosongkan", false],
            ["Jenis APN", "default,supl", true],
            ["Protokol APN", "IPv4/IPv6", false],
            ["MCC/MNC", "biarkan default, jangan diubah", false]
          ];
        }

        function renderApn(provider) {
          var guide = APN_GUIDES[provider] || APN_GUIDES["Lainnya"];
          var isFiber = guide.type === "fiber";
          $("apnCard").setAttribute("aria-label",
            isFiber ? "Setting terbaik " + provider + " (internet rumah/fiber)"
                    : "Panduan APN terbaik " + provider);
          $("apnTitle").textContent = isFiber
            ? "📶 Setting Terbaik " + provider + " (Fiber)"
            : "📶 APN Terbaik " + provider;
          $("apnIntro").innerHTML = isFiber
            ? "<b>APN tidak berlaku untuk internet rumah/fiber</b> seperti " + provider +
              " — APN itu setting jaringan seluler. Untuk fiber, ini setting terbaiknya:"
            : "Setting APN resmi " + guide.operator + " untuk " + provider +
              ". Isi persis seperti ini — yang ditulis <b>kosongkan</b> memang harus dibiarkan kosong, jangan diisi apa pun. Panduan ini mengikuti pilihan provider di atas.";

          var table = $("apnTable");
          table.innerHTML = "";
          apnRows(guide, provider).forEach(function (r) {
            var row = document.createElement("div");
            row.className = "apn-row";
            var label = document.createElement("span");
            label.textContent = r[0];
            var val = document.createElement("b");
            if (r[2]) {
              // Nilai APN/DNS ditampilkan sebagai kode; catatan alternatif di luar kode.
              var parts = r[1].split(" (alternatif resmi: ");
              var code = document.createElement("code");
              code.textContent = parts[0];
              val.appendChild(code);
              if (parts[1]) val.appendChild(document.createTextNode(" (alternatif resmi: " + parts[1]));
            } else {
              val.textContent = r[1];
            }
            row.appendChild(label);
            row.appendChild(val);
            table.appendChild(row);
          });

          $("copyApnBtn").innerHTML = isFiber
            ? "📋 &nbsp;Salin setting terbaik " + provider
            : "📋 &nbsp;Salin setting APN " + provider;
          $("copyApnConfirm").className = "copy-confirm";
          $("copyApnConfirm").textContent = "";

          $("apnStepsTitle").textContent = isFiber ? "Cara terapkan" : "Cara pasang di Android";
          var steps = isFiber ? [
            "Sambungkan HP/laptop ke <b>WiFi 5GHz</b> router " + provider + " (biasanya nama WiFi-nya berakhiran <b>_5G</b>), atau pakai <b>kabel LAN</b> kalau bisa",
            "<b>Dekatkan</b> perangkat ke router — jauh + tembok tebal bikin ping naik-turun",
            "Di Android: <b>Pengaturan → Jaringan → DNS Pribadi (Private DNS)</b> → pilih nama host → isi <b>one.one.one.one</b> → Simpan. Di router/PC, DNS isi <b>1.1.1.1</b> dan <b>8.8.8.8</b>",
            "<b>Restart modem/ONT</b>: cabut listrik <b>1 menit</b>, colok lagi, tunggu sampai lampu internet stabil",
            "Jalankan <b>Mode Diagnosa</b> lagi dan bandingkan <b>median Cloudflare</b>-nya sebelum vs sesudah"
          ] : [
            "Buka <b>Pengaturan</b>",
            "Masuk ke <b>Kartu SIM</b>, lalu pilih <b>" + guide.sim + "</b>",
            "Buka <b>Nama Titik Akses (APN)</b>",
            "Tap <b>tambah APN baru</b> (ikon +)",
            "Isi setting persis seperti tabel di atas, lalu <b>Simpan</b>",
            "<b>Pilih APN</b> " + guide.nama + " yang baru dibuat",
            "Nyalakan <b>mode pesawat 10 detik</b>, lalu matikan lagi supaya jaringan menyambung ulang dengan APN baru"
          ];
          var ol = $("apnSteps");
          ol.innerHTML = "";
          steps.forEach(function (s) {
            var li = document.createElement("li");
            li.innerHTML = s;
            ol.appendChild(li);
          });

          var note = $("apnNote");
          var complaint = guide.complaint || ("komplain ke <b>" + provider + "</b>, sekalian sebutkan alamat lengkap area yang terkendala");
          if (isFiber) {
            note.innerHTML =
              "<p><b>Catatan jujur:</b> untuk fiber, ping <b>ratusan sampai ribuan ms</b> biasanya dari WiFi yang jauh/penuh, router yang perlu restart, atau jaringan " + provider + " di area kamu lagi bermasalah — bukan dari APN, karena APN memang tidak dipakai di fiber.</p>" +
              "<p>Buktikan sendiri: jalankan <b>Mode Diagnosa</b> sebelum dan sesudah setting di atas, bandingkan <b>median Cloudflare</b>-nya. Coba juga dekat router / pakai kabel LAN — kalau di kabel tetap ribuan, itu murni jaringan provider.</p>" +
              "<p>Kalau tetap tinggi juga, <b>Save log.txt</b> di atas lalu " + complaint + ".</p>";
          } else if (guide.type === "generic") {
            note.innerHTML =
              "<p><b>Catatan jujur:</b> ini APN generik yang dipakai banyak operator. Karena provider kamu tidak ada di daftar, <b>cek APN resmi operator kamu</b> di situs/aplikasi resminya — APN resmi selalu lebih benar daripada APN “gaming / anti lemot” dari blog-blog, yang kebanyakan karangan dan proxy lamanya justru bisa menambah lag.</p>" +
              "<p>Kalau ping kamu sudah <b>ratusan sampai ribuan ms</b>, penyebabnya biasanya BTS/jaringan di area kamu lagi penuh, bukan APN — APN yang salah umumnya bikin internet mati total, bukan ping ribuan. Tetap layak dicoba, lalu buktikan sendiri: jalankan <b>Mode Diagnosa</b> sebelum dan sesudah ganti APN, bandingkan <b>median Cloudflare</b>-nya.</p>" +
              "<p>Kalau tetap tinggi juga, <b>Save log.txt</b> di atas lalu komplain ke provider kamu, sekalian sebutkan alamat lengkap area yang terkendala.</p>";
          } else {
            note.innerHTML =
              "<p><b>Catatan jujur:</b> ini APN resmi dari " + guide.operator + " sendiri — sumbernya: <a href=\"" + guide.source + "\" target=\"_blank\" rel=\"noopener noreferrer\">" + guide.sourceLabel + "</a>. Hindari APN “gaming / anti lemot” dari blog-blog: kebanyakan karangan, dan proxy lamanya justru bisa menambah lag.</p>" +
              "<p>Kalau ping kamu sudah <b>ratusan sampai ribuan ms</b>, penyebabnya biasanya BTS/jaringan " + provider + " di area kamu lagi penuh, bukan APN — APN yang salah umumnya bikin internet mati total, bukan ping ribuan. Tetap layak dicoba, lalu buktikan sendiri: jalankan <b>Mode Diagnosa</b> sebelum dan sesudah ganti APN, bandingkan <b>median Cloudflare</b>-nya.</p>" +
              "<p>Kalau tetap tinggi juga, <b>Save log.txt</b> di atas lalu " + complaint + ".</p>";
          }
        }

        function apnCopyText(provider) {
          var guide = APN_GUIDES[provider] || APN_GUIDES["Lainnya"];
          if (guide.type === "fiber") {
            return [
              "Setting Terbaik " + provider + " (internet rumah/fiber — APN tidak berlaku)",
              "Jaringan: WiFi 5GHz, atau kabel LAN langsung ke router/modem",
              "Posisi: dekatkan perangkat ke router",
              "DNS utama: 1.1.1.1",
              "DNS cadangan: 8.8.8.8",
              "Private DNS (Android): one.one.one.one",
              "Restart modem/ONT: cabut listrik 1 menit, colok lagi, tunggu lampu internet stabil"
            ].join("\n");
          }
          var lines = [
            "APN Terbaik " + provider,
            "Nama: " + guide.nama,
            "APN: " + guide.apn
          ];
          if (guide.apnAlt) lines.push("APN alternatif resmi: " + guide.apnAlt);
          lines.push(
            "Username: (kosongkan)",
            "Password: (kosongkan)",
            "Proxy: (kosongkan)",
            "Port: (kosongkan)",
            "Jenis APN: default,supl",
            "Protokol APN: IPv4/IPv6",
            "MCC/MNC: biarkan default, jangan diubah"
          );
          if (guide.source) lines.push("Sumber resmi: " + guide.source);
          if (guide.type === "generic") lines.push("Catatan: APN generik — cek APN resmi operator kamu.");
          return lines.join("\n");
        }

        /* ---------------- Salin setting APN (sesuai provider terpilih) ---------------- */
        $("copyApnBtn").addEventListener("click", function () {
          var provider = state.provider;
          var text = apnCopyText(provider);
          var confirm = $("copyApnConfirm");
          function done(ok) {
            confirm.textContent = ok
              ? "✓ Setting " + provider + " tersalin — tinggal tempel di catatan, atau ikuti tabel di atas saat mengisi."
              : "Browser menolak menyalin otomatis. Salin manual dari tabel di atas ya.";
            confirm.className = "copy-confirm show";
          }
          function fallback() {
            var ta = document.createElement("textarea");
            ta.value = text;
            ta.setAttribute("readonly", "");
            ta.style.position = "fixed";
            ta.style.opacity = "0";
            document.body.appendChild(ta);
            ta.select();
            var ok = false;
            try { ok = document.execCommand("copy"); } catch (e) { ok = false; }
            ta.remove();
            done(ok);
          }
          if (navigator.clipboard && navigator.clipboard.writeText) {
            navigator.clipboard.writeText(text).then(function () { done(true); }, fallback);
          } else {
            fallback();
          }
        });

        /* ---------------- Save log.txt (lengkap) ---------------- */
        $("exportBtn").addEventListener("click", function () {
          var now = new Date();
          var avg = state.ok ? Math.round(state.sum / state.ok) : null;
          var jitter = state.jitterCount ? Math.round(state.jitterSum / state.jitterCount) : null;
          var failPct = state.total ? Math.round((state.failed / state.total) * 1000) / 10 : 0;
          function line(e) {
            return dateTime(e.time) + "  #" + e.seq + "  " + e.target + "  " +
              (e.ms == null ? "TIMEOUT" : e.ms + " ms") + "  " + e.status;
          }
          var lines = [];
          lines.push("LOG AUTO PING LENGKAP — BUKTI LAG PROVIDER");
          lines.push("===========================================");
          lines.push("Provider       : " + state.provider);
          lines.push("Target ping    : " + TARGETS[state.targetKey].name + " (" + TARGETS[state.targetKey].url + ")");
          lines.push("Interval       : " + String(state.interval / 1000).replace(".", ",") + " detik");
          lines.push("Waktu mulai    : " + (state.sessionStart ? dateTime(state.sessionStart) : "-"));
          lines.push("Waktu selesai  : " + dateTime(now) + " (saat log disimpan)");
          lines.push("Durasi pantau  : " + fmtDur(durationMs()));
          lines.push("");
          lines.push("RINGKASAN STATISTIK");
          lines.push("-------------------");
          lines.push("Total ping         : " + state.total);
          lines.push("Berhasil           : " + state.ok);
          lines.push("Gagal / timeout    : " + state.failed + " (" + String(failPct).replace(".", ",") + "%)");
          lines.push("Rata-rata          : " + (avg == null ? "-" : avg + " ms"));
          lines.push("Tercepat           : " + (state.ok ? state.min + " ms" : "-"));
          lines.push("Terlambat          : " + (state.ok ? state.max + " ms" : "-"));
          lines.push("Jitter (rata-rata) : " + (jitter == null ? "-" : jitter + " ms"));
          lines.push("Lonjakan >150 ms   : " + state.spikes + " kejadian");
          lines.push("");
          lines.push("DAFTAR LENGKAP SEMUA PING (" + state.allLog.length + " ping, urut waktu)");
          lines.push("--------------------------------------------------");
          lines.push("Tanggal Jam          No    Target      Hasil      Status");
          if (!state.allLog.length) {
            lines.push("(belum ada ping tercatat)");
          } else {
            state.allLog.forEach(function (e) { lines.push(line(e)); });
          }
          lines.push("");
          lines.push("DAFTAR LONJAKAN (>150 ms) & TIMEOUT (" + state.log.length + " kejadian)");
          lines.push("--------------------------------------------------");
          if (!state.log.length) {
            lines.push("(tidak ada lonjakan di atas 150 ms atau timeout selama sesi ini)");
          } else {
            state.allLog.forEach(function (e) {
              if (e.ms == null || e.ms > SPIKE_MS) lines.push(line(e));
            });
          }
          if (state.diag.started && DIAG_KEYS.some(function (k) { return state.diag[k].total; })) {
            var dc = diagConclusion();
            lines.push("");
            lines.push("DIAGNOSA CLOUDFLARE vs TELEGRAM, DISCORD, META, YOUTUBE, MUSE.AI, GITHUB, VERCEL, WHATSAPP & SUPABASE");
            lines.push("-------------------------------");
            DIAG_KEYS.map(function (k) { return [TARGETS[k].name, state.diag[k]]; }).forEach(function (pair) {
              var s = diagSummary(pair[1]);
              lines.push(pair[0] + ": " + s.total + " ping, rata-rata " + (s.avg == null ? "-" : s.avg + " ms") +
                ", median " + (s.median == null ? "-" : s.median + " ms") +
                ", tercepat " + (s.min == null ? "-" : s.min + " ms") +
                ", terlambat " + (s.max == null ? "-" : s.max + " ms") +
                ", jitter " + (s.jitter == null ? "-" : s.jitter + " ms") +
                ", timeout " + String(s.failPct).replace(".", ",") + "% (" + s.failed + "x)" +
                ", lonjakan >150 ms: " + s.spikes);
            });
            dc.services.forEach(function (svc) { lines.push("- " + svc.text); });
            lines.push("Kesimpulan: " + dc.title);
            lines.push("Saran: " + dc.advice);
          }
          lines.push("");
          lines.push("Catatan: latensi diukur via HTTPS dari browser (bukan ICMP),");
          lines.push("jadi angka sedikit lebih tinggi dari ping ICMP, tetapi lonjakan");
          lines.push("dan timeout tetap menunjukkan lag di jaringan/provider " + state.provider + ".");

          var blob = new Blob([lines.join("\n") + "\n"], { type: "text/plain;charset=utf-8" });
          var a = document.createElement("a");
          a.href = URL.createObjectURL(blob);
          a.download = "log.txt";
          document.body.appendChild(a);
          a.click();
          setTimeout(function () {
            URL.revokeObjectURL(a.href);
            a.remove();
          }, 1000);

          var confirm = $("saveConfirm");
          confirm.textContent = "✓ log.txt disimpan ke folder Download — berisi " +
            state.allLog.length + " ping lengkap (" + state.provider + ", " +
            state.spikes + " lonjakan, " + state.failed + " timeout). Cek folder Download di HP kamu.";
          confirm.className = "save-confirm show";
        });

        /* ---------------- Jam durasi & resize ---------------- */
        setInterval(function () {
          if (state.running) $("stDur").textContent = fmtDur(durationMs());
        }, 500);
        var resizeTimer = null;
        window.addEventListener("resize", function () {
          clearTimeout(resizeTimer);
          resizeTimer = setTimeout(function () { drawGraph(); drawDiagGraph(); }, 120);
        });
        if (window.matchMedia) {
          var mq = window.matchMedia("(prefers-color-scheme: dark)");
          if (mq.addEventListener) mq.addEventListener("change", drawGraph);
        }

        renderApn(state.provider);
        drawGraph();
        start(); // auto ping langsung jalan saat halaman dibuka
      })();
    
