// «Озвучити фразу»: a written phrase, or a whole list of them, in the picked character's voice — played,
// saved as mp3, or all together as one zip.
// Each phrase is a short Live session of its own (POST /api/speak/session): it reads the phrase and is closed
// here. It never touches the call, the conversation or the picked voice. The sound is taken straight from the
// session (no microphone), so what is heard is exactly what is saved. mp3 and zip are made in the browser.
(() => {
  "use strict";
  const PARALLEL = 3;          // sessions open at once for a list
  const TRIES = 2;             // a phrase that failed or came out in other words is read once more
  const LOUD = 0.012;          // a peak above this is voice, below it silence
  const WORKLET = `registerProcessor("speak-tap", class extends AudioWorkletProcessor {
    constructor() { super(); this.buf = new Float32Array(2048); this.n = 0; }
    process(inputs) {
      const x = inputs[0] && inputs[0][0];
      if (x) for (let i = 0; i < x.length; i++) {
        this.buf[this.n++] = x[i];
        if (this.n === this.buf.length) { this.port.postMessage(this.buf.slice()); this.n = 0; }
      }
      return true;
    }
  });`;

  // ── Text ──
  const words = (s) => s.toLowerCase().replace(/[’ʼ`´]/g, "'").replace(/[^\p{L}\p{N}']+/gu, " ").trim();
  const safeName = (s) => s.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim().slice(0, 80);
  // A line that is only a name: «lena.lisova», «1. lena.lisova», «### 2. olenka_shtefan», «@nick».
  const nameOf = (line) => {
    const m = line.trim().replace(/^#+\s*/, "").match(/^(?:\d+\s*[.)]\s+)?@?([\p{L}\p{N}_][\p{L}\p{N}_.-]*)$/u);
    return m && /[\p{L}_]/u.test(m[1]) && !/[.]$/.test(m[1]) ? safeName(m[1]) : "";
  };
  // Phrases are parted by an empty line. A name on its own line names the phrase after it; without one it is a number.
  function parseList(raw) {
    const items = [];
    let name = "";
    for (const block of raw.replace(/\r/g, "").split(/\n\s*\n/)) {
      const lines = block.split("\n").map((x) => x.trim()).filter(Boolean);
      if (!lines.length) continue;
      const own = nameOf(lines[0]);
      if (own) { name = own; lines.shift(); }
      const text = lines.join(" ");
      if (!text) continue;
      items.push({ name, text });
      name = "";
    }
    const used = new Set();
    items.forEach((it, i) => {
      const base = it.name || String(i + 1).padStart(2, "0");
      let n = base;
      for (let k = 2; used.has(n.toLowerCase()); k++) n = base + "_" + k;
      used.add(n.toLowerCase());
      it.name = n;
    });
    return items;
  }

  // ── Sound ──
  function join(chunks) {
    const out = new Float32Array(chunks.reduce((n, c) => n + c.length, 0));
    let at = 0;
    for (const c of chunks) { out.set(c, at); at += c.length; }
    return out;
  }
  // Silence cut at both ends, every phrase brought to about the same loudness.
  function polish(pcm, rate) {
    let a = 0, b = pcm.length - 1;
    while (a < b && Math.abs(pcm[a]) < LOUD) a++;
    while (b > a && Math.abs(pcm[b]) < LOUD) b--;
    const cut = pcm.slice(Math.max(0, a - Math.round(rate * 0.25)), Math.min(pcm.length, b + Math.round(rate * 0.5)));
    let sum = 0, n = 0, peak = 0;
    const win = Math.round(rate * 0.05);
    for (let i = 0; i < cut.length; i += win) {
      let s = 0;
      const end = Math.min(cut.length, i + win);
      for (let j = i; j < end; j++) { s += cut[j] * cut[j]; peak = Math.max(peak, Math.abs(cut[j])); }
      if (s / (end - i) > 0.0001) { sum += s; n += end - i; } // pauses don't count
    }
    if (!n || !peak) return cut;
    const gain = Math.min(0.14 / Math.sqrt(sum / n), 0.89 / peak);
    for (let i = 0; i < cut.length; i++) cut[i] *= gain;
    return cut;
  }
  let lameReady = null;
  function loadLame() {
    lameReady = lameReady || new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "vendor/lame.js";
      s.onload = () => resolve(window.lamejs);
      s.onerror = () => { lameReady = null; reject(new Error("не завантажився кодувальник mp3")); };
      document.head.append(s);
    });
    return lameReady;
  }
  async function toMp3(pcm, rate) {
    const lame = await loadLame();
    const step = rate > 48000 ? Math.round(rate / 48000) : 1; // 96 / 192 kHz sound cards: mp3 stops at 48
    const n = Math.floor(pcm.length / step);
    const pcm16 = new Int16Array(n);
    for (let i = 0; i < n; i++) {
      let v = 0;
      for (let k = 0; k < step; k++) v += pcm[i * step + k];
      pcm16[i] = Math.max(-1, Math.min(1, v / step)) * 32767;
    }
    const enc = new lame.Mp3Encoder(1, rate / step, 160);
    const parts = [];
    for (let i = 0; i < n; i += 1152 * 40) {
      parts.push(new Uint8Array(enc.encodeBuffer(pcm16.subarray(i, i + 1152 * 40))));
      await new Promise((r) => setTimeout(r)); // the page stays alive
    }
    parts.push(new Uint8Array(enc.flush()));
    return new Blob(parts, { type: "audio/mpeg" });
  }

  // ── Zip: stored, not packed (mp3 doesn't shrink), names in UTF-8 ──
  const CRC = new Uint32Array(256).map((_, i) => {
    for (let k = 0; k < 8; k++) i = i & 1 ? 0xedb88320 ^ (i >>> 1) : i >>> 1;
    return i;
  });
  function crc32(bytes) {
    let c = 0xffffffff;
    for (const b of bytes) c = CRC[(c ^ b) & 255] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  }
  async function makeZip(files) {
    const now = new Date();
    const time = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
    const date = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
    const body = [], index = [];
    let offset = 0;
    for (const f of files) {
      const data = new Uint8Array(await f.blob.arrayBuffer());
      const name = new TextEncoder().encode(f.name);
      const common = (v, at) => { // the fields both headers share, from «version needed» on
        [[20, 2], [0x0800, 2], [0, 2], [time, 2], [date, 2], [crc32(data), 4], [data.length, 4], [data.length, 4], [name.length, 2]]
          .forEach(([x, size]) => { size === 2 ? v.setUint16(at, x, true) : v.setUint32(at, x, true); at += size; });
      };
      const head = new DataView(new ArrayBuffer(30));
      head.setUint32(0, 0x04034b50, true);
      common(head, 4);
      const entry = new DataView(new ArrayBuffer(46));
      entry.setUint32(0, 0x02014b50, true);
      entry.setUint16(4, 20, true);
      common(entry, 6);
      entry.setUint32(42, offset, true);
      body.push(head.buffer, name, data);
      index.push(entry.buffer, name);
      offset += 30 + name.length + data.length;
    }
    const end = new DataView(new ArrayBuffer(22));
    end.setUint32(0, 0x06054b50, true);
    end.setUint16(8, files.length, true);
    end.setUint16(10, files.length, true);
    end.setUint32(12, index.reduce((n, x) => n + x.byteLength, 0), true);
    end.setUint32(16, offset, true);
    return new Blob([...body, ...index, end.buffer], { type: "application/zip" });
  }
  function save(blob, name) {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }

  // ── The card ──
  // env (from app.js): $, backend, headers(), eventId(), clearOpus(sdp), voice() → {id, variant, label} or null,
  // volume(), speakerId(), beforePlay().
  window.initSpeak = (env) => {
    const { $ } = env;
    const el = (tag, cls, text) => {
      const x = document.createElement(tag);
      if (cls) x.className = cls;
      if (text) x.textContent = text;
      return x;
    };

    // One phrase read in one session → { pcm, rate, said }. `job` is the handle: job.stop() gives it up.
    function read(text, voice, job, audible) {
      return new Promise((resolve, reject) => {
        const peer = new RTCPeerConnection();
        const ctx = new (window.AudioContext || window.webkitAudioContext)();
        const audio = new Audio();
        const chunks = [];
        const target = words(text).length;
        let channel = null, said = "", sent = false, heard = false, quiet = 0, over = false;
        const end = (err) => {
          if (over) return;
          over = true;
          clearTimeout(timer);
          try { channel.send(JSON.stringify({ type: "session.close" })); } catch { /* not open */ }
          try { peer.close(); } catch { /* closed */ }
          audio.pause();
          audio.srcObject = null;
          const rate = ctx.sampleRate;
          ctx.close().catch(() => {});
          if (err || !heard) reject(err || new Error("немає звуку"));
          else resolve({ pcm: polish(join(chunks), rate), rate, said });
        };
        job.stop = () => end(new Error("stopped"));
        const timer = setTimeout(() => end(new Error("немає відповіді")), 30000 + text.length * 120);
        (async () => {
          ctx.resume().catch(() => {});
          const url = URL.createObjectURL(new Blob([WORKLET], { type: "application/javascript" }));
          await ctx.audioWorklet.addModule(url);
          URL.revokeObjectURL(url);
          // The session starts talking only with an audio stream coming in: a silent one stands in for the mic.
          const silent = ctx.createMediaStreamDestination();
          const zero = ctx.createConstantSource();
          zero.offset.value = 0;
          zero.connect(silent);
          zero.start();
          peer.addTrack(silent.stream.getAudioTracks()[0], silent.stream);
          peer.ontrack = (e) => {
            // The element is needed even for a silent take: Chrome feeds a remote stream to Web Audio only then.
            audio.srcObject = e.streams[0];
            audio.muted = !audible;
            audio.volume = env.volume();
            if (audible && env.speakerId() && audio.setSinkId) audio.setSinkId(env.speakerId()).catch(() => {});
            audio.play().catch(() => {});
            const tap = new AudioWorkletNode(ctx, "speak-tap", { numberOfOutputs: 1, channelCount: 1, channelCountMode: "explicit" });
            ctx.createMediaStreamSource(e.streams[0]).connect(tap);
            tap.connect(silent); // an unconnected node may not run; it plays nothing out
            tap.port.onmessage = ({ data }) => {
              if (over) return;
              let peak = 0;
              for (const v of data) peak = Math.max(peak, Math.abs(v));
              if (peak > LOUD) { heard = true; quiet = 0; } else quiet += data.length / ctx.sampleRate;
              if (heard) chunks.push(data);
              // Her words come as text ahead of the sound: with all of them in, a short quiet is the end;
              // otherwise it may be a pause in the middle.
              if (heard && quiet > (words(said).length >= target * 0.95 ? 1.2 : 3.5)) end();
            };
          };
          channel = peer.createDataChannel("oai-events");
          channel.onmessage = (e) => {
            let event;
            try { event = JSON.parse(e.data); } catch { return; }
            if (event.type === "session.started" && !sent) {
              sent = true;
              // Like the call's greeting: a moment after the start, as speakable context.
              setTimeout(() => {
                if (over) return;
                channel.send(JSON.stringify({ type: "session.commentary.append", delegation_id: null, event_id: env.eventId("say"),
                  content: "Tell the user now, out loud, this exact phrase and nothing else: «" + text + "»" }));
              }, 700);
            } else if (event.type === "session.output_transcript.delta") said += event.delta || "";
            else if (event.type === "session.closed") end();
            else if (event.type === "error") {
              const message = (event.error && event.error.message) || "помилка";
              if (!/session is closing/i.test(message)) end(new Error(message));
            }
          };
          channel.onclose = () => end();
          await peer.setLocalDescription(await peer.createOffer());
          const res = await fetch(env.backend + "/api/speak/session", { method: "POST", headers: env.headers(),
            body: JSON.stringify({ sdp: env.clearOpus(peer.localDescription.sdp), voice: voice.id, voice_variant: voice.variant }) });
          if (!res.ok) throw new Error("сервер відповів " + res.status);
          const { sdp } = await res.json();
          if (!over) await peer.setRemoteDescription({ type: "answer", sdp });
        })().catch(end);
      });
    }
    const exact = (text, said) => !said || words(text) === words(said);

    // ── One phrase: listen, then save the very same take ──
    let one = null;      // the phrase being read now
    let take = null;     // the last one: { key, name, pcm, rate }
    let player = null;   // a finished take played again
    const keyOf = (text, v) => [v.id, v.variant || "", text].join("|");
    function stopPlayer() {
      if (!player) return;
      player.audio.pause();
      URL.revokeObjectURL(player.audio.src);
      player.done();
      player = null;
    }
    function play(blob, button, idle) {
      stopPlayer();
      env.beforePlay();
      const audio = new Audio(URL.createObjectURL(blob));
      audio.volume = env.volume();
      if (env.speakerId() && audio.setSinkId) audio.setSinkId(env.speakerId()).catch(() => {});
      player = { audio, button, done: () => { button.textContent = idle; } };
      button.textContent = "■";
      audio.onended = stopPlayer;
      audio.play().catch(stopPlayer);
    }
    async function speakOne(audible) {
      if (one) { one.stop(); return null; }
      const text = $("speakText").value.trim();
      const voice = env.voice();
      if (!voice) return null;
      if (!text) { $("speakInfo").textContent = "Спершу напишіть фразу."; return null; }
      env.beforePlay();
      stopPlayer();
      one = { stop() {} };
      showVoice();
      $("speakInfo").textContent = audible ? "Озвучую…" : "Записую…";
      try {
        const got = await read(text, voice, one, audible);
        take = { key: keyOf(text, voice), pcm: got.pcm, rate: got.rate };
        $("speakInfo").textContent = exact(text, got.said) ? "" : "Сказано трохи інакше, ніж написано: перевірте на слух.";
        return take;
      } catch (err) {
        $("speakInfo").textContent = err.message === "stopped" ? "" : "Не вдалося озвучити: " + err.message;
        return null;
      } finally {
        one = null;
        showVoice();
      }
    }
    async function saveOne() {
      const text = $("speakText").value.trim();
      const voice = env.voice();
      if (!voice) return;
      const ready = take && take.key === keyOf(text, voice) ? take : await speakOne(false);
      if (!ready) return;
      try {
        const name = safeName(voice.label + " - " + text.split(/\s+/).slice(0, 4).join(" ").replace(/[.,!?…:;«»]+/g, ""));
        save(await toMp3(ready.pcm, ready.rate), name + ".mp3");
      } catch (err) {
        $("speakInfo").textContent = "Не вдалося зберегти: " + err.message;
      }
    }

    // ── A list → zip ──
    let list = null; // { items, voice, running, stopped }
    const info = (text) => { $("speakListInfo").textContent = text; };
    function showItem(it) {
      const [cls, text] = {
        wait: ["", "у черзі"], read: ["busy", "озвучую…"], ok: ["ok", "готово"],
        check: ["warn", "перевірте слова"], fail: ["err", it.error || "помилка"], stop: ["", "зупинено"],
      }[it.state];
      it.status.className = "speak-status " + cls;
      it.status.textContent = text;
      it.playBtn.disabled = it.saveBtn.disabled = !it.mp3;
      it.againBtn.disabled = it.state === "read" || it.state === "wait";
      it.row.title = it.state === "check" ? "Прозвучало: " + it.said : it.text;
    }
    function showList() {
      const done = list ? list.items.filter((it) => it.mp3).length : 0;
      const running = Boolean(list && list.running);
      $("speakListBtn").textContent = running ? "■ Зупинити" : "Озвучити список";
      $("speakListBtn").disabled = !running && !(env.voice() && parseList($("speakList").value).length);
      $("speakZip").disabled = running || !done;
      $("speakList").disabled = running;
      if (!list) return;
      const bad = list.items.filter((it) => it.state === "fail").length;
      const check = list.items.filter((it) => it.state === "check").length;
      info(`Готово ${done} з ${list.items.length}` + (bad ? `, з помилкою: ${bad}` : "") + (check ? `, перевірити: ${check}` : "") + ".");
    }
    async function readItem(it) {
      const { voice } = list;
      it.mp3 = null;
      for (let n = 1; n <= TRIES; n++) {
        it.state = "read";
        showItem(it);
        try {
          const got = await read(it.text, voice, it.job = { stop() {} }, false);
          it.mp3 = await toMp3(got.pcm, got.rate);
          it.said = got.said;
          it.state = exact(it.text, got.said) ? "ok" : "check";
        } catch (err) {
          it.state = err.message === "stopped" ? "stop" : "fail";
          it.error = err.message;
        }
        it.job = null;
        if (it.state === "ok" || it.state === "stop") break;
      }
      showItem(it);
      showList();
    }
    async function run(items) {
      const mine = list;
      const queue = items.slice();
      mine.running = true;
      mine.stopped = false;
      queue.forEach((it) => { it.state = "wait"; showItem(it); });
      showList();
      await Promise.all(Array.from({ length: Math.min(PARALLEL, queue.length) }, async () => {
        while (queue.length && !mine.stopped) await readItem(queue.shift());
      }));
      queue.forEach((it) => { it.state = it.mp3 ? "ok" : "stop"; showItem(it); });
      mine.running = false;
      showList();
    }
    function startList() {
      if (list && list.running) {
        list.stopped = true;
        list.items.forEach((it) => it.job && it.job.stop());
        return;
      }
      const voice = env.voice();
      const items = parseList($("speakList").value);
      if (!voice || !items.length) return;
      env.beforePlay();
      stopPlayer();
      list = { items, voice, running: false, stopped: false };
      $("speakItems").replaceChildren(...items.map((it) => {
        it.row = el("li", "speak-item");
        it.status = el("span", "speak-status");
        it.playBtn = el("button", "pill-btn ghost", "▶");
        it.saveBtn = el("button", "pill-btn ghost", "mp3");
        it.againBtn = el("button", "pill-btn ghost", "↻");
        [[it.playBtn, "Прослухати"], [it.saveBtn, "Завантажити mp3"], [it.againBtn, "Озвучити ще раз"]].forEach(([b, label]) => {
          b.type = "button";
          b.title = label;
          b.setAttribute("aria-label", label + ": " + it.name);
        });
        it.playBtn.onclick = () => { if (player && player.button === it.playBtn) stopPlayer(); else play(it.mp3, it.playBtn, "▶"); };
        it.saveBtn.onclick = () => save(it.mp3, it.name + ".mp3");
        it.againBtn.onclick = () => { if (!list.running) run([it]); };
        it.row.append(el("span", "speak-name", it.name), it.status, it.playBtn, it.saveBtn, it.againBtn);
        return it.row;
      }));
      run(items);
    }
    async function saveZip() {
      const files = list.items.filter((it) => it.mp3).map((it) => ({ name: it.name + ".mp3", blob: it.mp3 }));
      const d = new Date();
      const day = [d.getFullYear(), String(d.getMonth() + 1).padStart(2, "0"), String(d.getDate()).padStart(2, "0")].join("-");
      save(await makeZip(files), safeName(list.voice.label + " " + day) + ".zip");
    }
    function countList() {
      const items = parseList($("speakList").value);
      if (!list || !list.running) {
        const names = items.slice(0, 3).map((it) => it.name).join(", ");
        info(items.length ? `Фраз: ${items.length}. Файли: ${names}${items.length > 3 ? "…" : ""}` : "");
      }
      $("speakListBtn").disabled = !(list && list.running) && !(env.voice() && items.length);
    }

    function showVoice() {
      const voice = env.voice();
      $("speakVoiceName").textContent = voice ? voice.label + voice.note : "";
      $("speakBtn").textContent = one ? "■ Стоп" : "▶ Озвучити";
      $("speakBtn").disabled = !one && !voice;
      $("speakSave").disabled = Boolean(one) || !voice;
      $("speakListBtn").disabled = !(list && list.running) && !(voice && parseList($("speakList").value).length);
    }
    $("speakBtn").addEventListener("click", () => speakOne(true));
    $("speakSave").addEventListener("click", saveOne);
    $("speakList").addEventListener("input", countList);
    $("speakListBtn").addEventListener("click", startList);
    $("speakZip").addEventListener("click", saveZip);
    window.addEventListener("beforeunload", (e) => { if (list && list.running) e.preventDefault(); });
    return { showVoice };
  };
  window.initSpeak.parseList = parseList;
  window.initSpeak.makeZip = makeZip;
})();
