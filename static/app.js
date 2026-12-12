'use strict';

const PREFETCH_SIZE = 3;
const TICK_MS = 500;
// Khoảng nghỉ giữa hai câu liền nhau. Trước đây phụ thuộc nhịp tick nên dao
// động 0-500ms (trung bình ~250ms); cố định 300ms cho nhịp đọc đều.
const SENTENCE_GAP_MS = 300;
// Đoạn dài hơn ngần này từ thì nút "Xuống dòng" mới cắt.
const MAX_WORDS_PER_LINE = 50;

/* ---------- Quản lý tab ----------
   Khối này CHỈ phụ thuộc vào tham số `storage`, không đụng DOM hay Audio, để
   tests/js/tab_store.test.js trích ra chạy bằng node. Đừng xoá hay đổi tên hai
   dòng đánh dấu START/END: test tìm khối theo chúng. */
/* TAB_STORE_START */
const TabStore = (() => {
  const MAX_TABS = 8;
  const MAX_NAME = 20;
  const META_KEY = '__tabs__';
  // Hai khoá của bản chưa có tab, chỉ còn dùng để di chuyển dữ liệu.
  const LEGACY_QUEUE_KEY = '__queue_texts__';
  const LEGACY_ITEMS_KEY = '__base64_items__';
  const tabKey = (id) => '__tab_' + id + '__';
  const itemsKey = (id) => '__tab_items_' + id + '__';

  // Thứ tự đọc lại khi trả nội dung chưa đọc về hàng đợi: câu đã tải xong đứng
  // trước câu đang tải, rồi mới tới phần còn lại. Không đột biến đầu vào.
  const mergeUnread = (items, loadingText, queue) =>
    items.map((item) => item.text).concat(typeof loadingText === 'string' ? [loadingText] : [], queue);

  const create = (storage) => {
    let meta = { order: [], active: '', seq: 1 };
    // Bản trong bộ nhớ là nguồn chính: storage ném lỗi (chế độ riêng tư, đầy
    // dung lượng) thì tab vẫn chạy được, chỉ không sống qua lần tải lại.
    const tabs = new Map();
    const itemsById = new Map();

    const read = (key) => {
      try {
        return JSON.parse(storage.getItem(key));
      } catch (e) {
        return null;
      }
    };
    const write = (key, value) => {
      try {
        storage.setItem(key, JSON.stringify(value));
        return true;
      } catch (e) {
        console.error(e);
        return false;
      }
    };
    const remove = (key) => {
      try {
        storage.removeItem(key);
      } catch (e) {
        console.error(e);
      }
    };

    const persistMeta = () => write(META_KEY, meta);
    const persistTab = (id) => write(tabKey(id), tabs.get(id));
    const persistItems = (id) => write(itemsKey(id), itemsById.get(id));

    const strings = (value) => (Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []);
    const itemList = (value) =>
      Array.isArray(value) ? value.filter((v) => v && typeof v.text === 'string') : [];

    const addTab = (id, name, queue, items) => {
      tabs.set(id, { name: name, queue: queue });
      itemsById.set(id, items);
    };

    const lowestFreeNumber = () => {
      const used = new Set();
      tabs.forEach((tab) => {
        const match = /^Tab (\d+)$/.exec(tab.name);
        if (match) used.add(parseInt(match[1], 10));
      });
      let n = 1;
      while (used.has(n)) n += 1;
      return n;
    };

    const load = () => {
      const raw = read(META_KEY);
      const validMeta = raw && Array.isArray(raw.order) && typeof raw.active === 'string';

      if (!validMeta) {
        // Chưa có tab nào: dữ liệu cũ (nếu có) thành Tab 1.
        addTab('t1', 'Tab 1', strings(read(LEGACY_QUEUE_KEY)), itemList(read(LEGACY_ITEMS_KEY)));
        meta = { order: ['t1'], active: 't1', seq: 2 };
        // Ghi khoá mới TRƯỚC, chỉ xoá khoá cũ khi mọi lần ghi đều thành công;
        // ngược lại một lần ghi lỗi giữa chừng là mất sạch dữ liệu người dùng.
        const ok = persistTab('t1') && persistItems('t1') && persistMeta();
        if (ok) {
          remove(LEGACY_QUEUE_KEY);
          remove(LEGACY_ITEMS_KEY);
        }
        return;
      }

      const order = [];
      let maxSeq = 0;
      raw.order.forEach((id) => {
        const data = read(tabKey(id));
        if (typeof id !== 'string' || !data || typeof data.name !== 'string') return;
        addTab(id, data.name, strings(data.queue), itemList(read(itemsKey(id))));
        order.push(id);
        const num = parseInt(id.slice(1), 10);
        if (num > maxSeq) maxSeq = num;
      });
      // seq hỏng thấp hơn id đang có thì id mới sẽ trùng id cũ.
      const seq = Math.max(typeof raw.seq === 'number' ? raw.seq : 1, maxSeq + 1);
      meta = { order: order, active: raw.active, seq: seq };

      if (order.length === 0) {
        addTab('t' + meta.seq, 'Tab ' + meta.seq, [], []);
        meta.order = ['t' + meta.seq];
        meta.seq += 1;
        persistTab(meta.order[0]);
        persistItems(meta.order[0]);
      }
      if (!tabs.has(meta.active)) meta.active = meta.order[0];
      persistMeta();
    };

    const closeTab = (id) => {
      if (!tabs.has(id) || meta.order.length <= 1) return { closed: false, nextActive: null };
      const index = meta.order.indexOf(id);
      meta.order.splice(index, 1);
      tabs.delete(id);
      itemsById.delete(id);
      remove(tabKey(id));
      remove(itemsKey(id));
      let nextActive = null;
      if (meta.active === id) {
        // Ưu tiên tab bên trái; đã xoá rồi nên order[index] là tab bên phải.
        nextActive = index > 0 ? meta.order[index - 1] : meta.order[index];
        meta.active = nextActive;
      }
      persistMeta();
      return { closed: true, nextActive: nextActive };
    };

    return {
      load: load,
      tabs: () =>
        meta.order.map((id) => ({ id: id, name: tabs.get(id).name, queueLength: tabs.get(id).queue.length })),
      activeId: () => meta.active,
      setActive: (id) => {
        if (!tabs.has(id)) return false;
        meta.active = id;
        persistMeta();
        return true;
      },
      create: () => {
        if (meta.order.length >= MAX_TABS) return null;
        // id dùng seq chỉ tăng để không bao giờ trùng id cũ (phản hồi TTS đến muộn
        // không được rơi vào tab mới). Tên hiển thị thì tách riêng: lấy số nhỏ nhất
        // còn trống, kẻo số cứ tăng mãi dù chỉ có tối đa MAX_TABS tab.
        const id = 't' + meta.seq;
        addTab(id, 'Tab ' + lowestFreeNumber(), [], []);
        meta.seq += 1;
        meta.order.push(id);
        persistTab(id);
        persistItems(id);
        persistMeta();
        return id;
      },
      rename: (id, name) => {
        if (!tabs.has(id) || typeof name !== 'string') return false;
        const clean = name.trim().slice(0, MAX_NAME).trim();
        if (!clean) return false;
        tabs.get(id).name = clean;
        persistTab(id);
        return true;
      },
      close: closeTab,
      getQueue: (id) => (tabs.has(id) ? tabs.get(id).queue.slice() : []),
      setQueue: (id, queue) => {
        if (!tabs.has(id)) return;
        tabs.get(id).queue = queue.slice();
        persistTab(id);
      },
      getItems: (id) => (itemsById.has(id) ? itemsById.get(id).slice() : []),
      setItems: (id, items) => {
        if (!itemsById.has(id)) return;
        itemsById.set(id, items.slice());
        persistItems(id);
      },
    };
  };

  return { MAX_TABS: MAX_TABS, MAX_NAME: MAX_NAME, mergeUnread: mergeUnread, create: create };
})();
/* TAB_STORE_END */

// Dòng mở/đóng khối code là cú pháp thuần tuý, nhưng ```python có chữ nên lọt
// qua bộ lọc chữ-số bên dưới. Server lọc sạch rồi trả 422, làm nháy thông báo
// lỗi vô ích — chặn luôn ở đây.
const isCodeFence = (line) => /^\s*(```|~~~)/.test(line);

// Lỗi tạm thời thì thử lại; lỗi do chính nội dung (413, 422) thì thử lại
// bao nhiêu lần cũng hỏng y như vậy, phải bỏ câu đó đi kẻo lặp vô hạn.
const isRetryable = (status) => !status || status === 429 || status >= 500;

const postJson = async (url, body, signal) => {
  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: signal,
    });
  } catch (e) {
    throw Object.assign(new Error('Không kết nối được máy chủ, sẽ thử lại.'), { retryAfter: 5 });
  }

  if (!res.ok) {
    let detail = 'Máy chủ trả lỗi ' + res.status + '.';
    try {
      const data = await res.json();
      if (data && data.detail) detail = data.detail;
    } catch (e) {
      // Thân phản hồi không phải JSON, giữ thông báo mặc định.
    }
    const retryAfter = parseInt(res.headers.get('Retry-After') || '', 10);
    throw Object.assign(new Error(detail), {
      status: res.status,
      retryAfter: isFinite(retryAfter) ? retryAfter : 5,
    });
  }

  return res.json();
};

/* ---------- Tự động xuống dòng ----------
   Dùng match() thay vì split() với lookbehind: Safari dưới 16.4 không hỗ trợ
   lookbehind và sẽ ném SyntaxError lúc phân tích, làm chết cả file script. */

const countWords = (s) => (s.trim().match(/\S+/g) || []).length;

const splitBy = (s, re) => (s.match(re) || [s]).map((p) => p.trim()).filter(Boolean);

// Dấu câu chỉ kết mảnh khi theo sau là khoảng trắng hoặc hết chuỗi. Nếu coi mọi
// dấu chấm là hết câu thì "5.6", "3.12.4" bị cắt thành "5." + "6", rồi khi ghép
// lại thành "5. 6" hoặc bị ngắt dòng giữa chừng. Chỉ dùng lookahead, không dùng
// lookbehind (xem chú thích đầu mục).
const SENTENCE_RE = /(?:[^.!?…]|\.(?=\S))+[.!?…]*\s*/g;
const CLAUSE_RE = /(?:[^,;:]|[,;:](?=\S))+[,;:]*\s*/g;

const hardSplit = (s, limit) => {
  const words = s.match(/\S+/g) || [];
  const out = [];
  for (let i = 0; i < words.length; i += limit) out.push(words.slice(i, i + limit).join(' '));
  return out;
};

const packIntoLines = (pieces, limit) => {
  const lines = [];
  let current = [];
  let wordCount = 0;
  for (const piece of pieces) {
    const n = countWords(piece);
    if (wordCount > 0 && wordCount + n > limit) {
      lines.push(current.join(' '));
      current = [];
      wordCount = 0;
    }
    current.push(piece);
    wordCount += n;
  }
  if (current.length) lines.push(current.join(' '));
  return lines;
};

const autoWrap = (text, limit) => {
  limit = limit || MAX_WORDS_PER_LINE;
  return text
    .split('\n')
    .map((paragraph) => {
      if (!paragraph.trim()) return '';
      // Đủ ngắn thì để nguyên — không cần mỗi câu một dòng.
      if (countWords(paragraph) <= limit) return paragraph.trim();

      const pieces = [];
      for (const sentence of splitBy(paragraph, SENTENCE_RE)) {
        if (countWords(sentence) <= limit) {
          pieces.push(sentence);
          continue;
        }
        // Câu tự nó đã quá dài: cắt tiếp ở dấu phẩy, rồi mới cắt cứng theo từ.
        for (const clause of splitBy(sentence, CLAUSE_RE)) {
          if (countWords(clause) <= limit) pieces.push(clause);
          else pieces.push(...hardSplit(clause, limit));
        }
      }
      return packIntoLines(pieces, limit).join('\n');
    })
    .join('\n');
};

/* ---------- Giữ luồng âm thanh luôn mở ----------
   Mỗi câu là một phần tử <audio> riêng. Giữa hai câu trình duyệt đóng luồng ra
   thiết bị; tai nghe USB/Bluetooth có DAC riêng nên cho DAC ngủ, câu sau phải
   đợi nó khởi động lại và nuốt mất 1-2 chữ đầu. Loa onboard không bị. Một
   AudioContext chạy song song giữ luồng mở để thiết bị không bao giờ ngủ giữa
   hai câu.

   Tín hiệu đủ lớn để DAC thức thì Chrome cũng coi là "đang phát" và hiện icon
   loa trên tab — không tránh được. Vì vậy chỉ chạy khi đang phát hoặc giữa hai
   câu đã sẵn sàng nối tiếp nhau; tạm dừng, hết câu sẵn sàng thì tắt ngay. Bật
   lại thì phải chờ DAC thức (warm-up) rồi mới phát câu. */

// Thời gian chờ DAC thức sau khi bật lại luồng. Phần bị nuốt trước đây là 1-2
// chữ, tức khoảng 0.3-0.6 giây.
const KEEP_ALIVE_WARMUP_MS = 600;
// resume() có thể treo mãi nếu trình duyệt chưa cho phát (trang chưa có thao
// tác nào). Không được để câu đọc kẹt theo, quá hạn thì cứ phát.
const KEEP_ALIVE_RESUME_TIMEOUT_MS = 1000;
// Sóng 15 Hz: dưới ngưỡng nghe của tai người, tai nghe/loa nhỏ gần như không
// phát ra được, nhưng DAC vẫn nhận mẫu khác 0. Đã thử trên tai nghe USB thật:
// nhiễu -80 dBFS (1e-4) KHÔNG đủ — sau bộ chỉnh âm lượng nó gần như về 0, DAC
// coi là im lặng và vẫn ngủ. Biên độ 0.02 (~-34 dBFS) thì giữ được.
const KEEP_ALIVE_FREQ_HZ = 15;
const KEEP_ALIVE_GAIN = 0.02;

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const AudioKeepAlive = function () {
  this.ctx = null;
  this.awake = false;
  this.warming = null;

  // Chỉ tạo khi sắp phát câu đầu tiên, không tạo lúc tải trang: AudioContext
  // tồn tại sớm là nguồn gây icon loa khi chưa đọc gì.
  this.create = () => {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    try {
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.value = KEEP_ALIVE_FREQ_HZ;
      gain.gain.value = KEEP_ALIVE_GAIN;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      this.ctx = ctx;
    } catch (e) {
      console.error(e);
    }
  };

  // Bật luồng; promise xong khi DAC đã kịp thức. Luồng đang chạy sẵn (câu nối
  // câu) thì xong ngay, không thêm độ trễ.
  this.wake = () => {
    this.awake = true;
    if (!this.ctx) this.create();
    if (!this.ctx) return Promise.resolve();
    if (this.warming) return this.warming;
    if (this.ctx.state === 'running') return Promise.resolve();
    const warming = Promise.race([this.ctx.resume(), delay(KEEP_ALIVE_RESUME_TIMEOUT_MS)])
      .then(() => delay(KEEP_ALIVE_WARMUP_MS))
      .catch((e) => console.error(e));
    this.warming = warming;
    warming.then(() => {
      if (this.warming === warming) this.warming = null;
    });
    return warming;
  };

  // Gọi suspend() kể cả khi resume() chưa xong: AudioContext xử lý hai lệnh
  // theo thứ tự nên trạng thái cuối vẫn là suspended. Chỉ kiểm tra state ở đây
  // thì bấm tạm dừng giữa lúc warm-up sẽ để luồng chạy mãi.
  // Bỏ luôn warm-up đang dở: lần wake() sau phải resume() lại từ đầu, vì
  // suspend() vừa gọi sẽ chạy sau resume() cũ.
  this.sleep = () => {
    if (!this.awake) return;
    this.awake = false;
    this.warming = null;
    if (this.ctx) this.ctx.suspend().catch((e) => console.error(e));
  };
};

/* ---------- Hàng đợi đọc ---------- */

const RunAudio = function (params) {
  this.queue_texts = [];
  this.base64_items = [];
  this.media = null;
  this.loading = false;
  this.loading_text = null;
  this.backoff_until = 0;
  this.outputEl = params.outputEl;
  this.queueEl = params.queueEl;
  this.statusEl = params.statusEl;
  this.playPauseEl = params.playPauseEl;
  this.store = params.store;
  this.tabsEl = params.tabsEl;
  this.keep_alive = new AudioKeepAlive();
  // Tăng mỗi lần chuyển/đóng tab/xoá hết. Lời gọi TTS ghi lại giá trị lúc bắt
  // đầu; về muộn mà lệch thì phải bỏ qua hoàn toàn (xem prefetch).
  this.generation = 0;
  this.tabs_signature = '';
  this.abort = null;
  // Vừa chuyển tab thì không tự phát: chuyển để xem hay sửa không nên bất ngờ
  // có tiếng. Nút phát hoặc thêm nội dung mới gỡ cờ này.
  this.held = false;
  // Câu đang chờ warm-up, chưa gọi play(). Bấm tạm dừng lúc này thì huỷ nó.
  this.starting = null;
  // Mốc sớm nhất được phát câu kế tiếp, để giữ khoảng nghỉ cố định giữa hai câu.
  this.next_at = 0;

  this.run = () => {
    this.store.load();
    this.add_event_play_pause(params.playPauseEl);
    this.add_event_next(params.nextEl);
    this.add_event_remove_all(params.removeAllEl);
    this.load_base64_items();
    this.load_queue_texts();
    this.render_tabs();
    setInterval(this.tick, TICK_MS);
  };

  this.tick = () => {
    this.prefetch();
    this.play_next();
    // Hết câu sẵn sàng (API chậm, hoặc đã đọc hết) thì tắt luồng giữ thức để
    // không hiện icon loa; câu sau sẽ warm-up lại trước khi phát.
    if (!this.media && this.base64_items.length === 0) this.keep_alive.sleep();
  };

  this.prefetch = () => {
    if (this.loading) return;
    if (this.base64_items.length >= PREFETCH_SIZE) return;
    if (Date.now() < this.backoff_until) return;
    if (!this.has()) return;

    const text = this.shift_queue();
    if (!text || !text.match(/[a-zA-Z0-9]+/) || isCodeFence(text)) return;

    const gen = this.generation;
    this.abort = new AbortController();
    this.loading = true;
    this.loading_text = text;
    this.render_base64_items();
    // Lưu kèm câu đang xử lý: đóng tab giữa chừng thì không mất nội dung.
    this.save_queue_texts(text);

    this.text_to_speech(text, this.abort.signal)
      .then((res) => {
        // Chuyển/đóng tab trong lúc chờ: câu này đã được trả về hàng đợi của tab
        // chủ rồi, đẩy vào base64_items nữa là nhân đôi và rò sang tab mới.
        if (gen !== this.generation) return;
        // Giữ TEXT GỐC để hiển thị. Chuẩn hoá chỉ phục vụ việc đọc, người dùng
        // không cần thấy phiên bản đã bị cắt câu.
        this.base64_items.push({ text: text, base64: res.base64, name: res.name });
        this.save_base64_items();
        this.save_queue_texts();
        this.set_status('');
      })
      .catch((err) => {
        console.error(err);
        if (gen !== this.generation) return;
        if (isRetryable(err.status)) {
          // Trả câu về đầu hàng đợi. Mất mạng hay bị giới hạn tốc độ không
          // được phép nuốt mất nội dung người dùng đã nhập.
          this.queue_texts.unshift(text);
          this.render_queue();
          this.backoff_until = Date.now() + (err.retryAfter || 5) * 1000;
        }
        this.save_queue_texts();
        this.set_status(err.message);
      })
      .finally(() => {
        // Phản hồi muộn thì không được đụng vào cờ: lúc này có thể một lời gọi
        // của tab khác đang chạy, đặt lại sẽ mở đường cho hai lời gọi song song.
        if (gen !== this.generation) return;
        // Phải đặt lại cờ này ở CẢ nhánh lỗi. Bỏ sót nhánh đó thì một lần
        // hỏng là hàng đợi kẹt cứng vĩnh viễn.
        this.loading = false;
        this.loading_text = null;
        this.render_base64_items();
      });
  };

  this.play_next = () => {
    if (this.media) return;
    if (this.held) return;
    if (this.base64_items.length === 0) return;
    if (Date.now() < this.next_at) return;

    const item = this.base64_items[0];
    const media = new Audio('data:audio/mpeg;base64,' + item.base64);
    media.onplay = () => this.set_play_button(true);
    media.onpause = () => {
      this.set_play_button(false);
      // Trình duyệt cũng phát sự kiện pause khi hết câu. Lúc đó không được tắt
      // luồng, câu kế tiếp nối ngay sau.
      if (!media.ended) this.keep_alive.sleep();
    };
    media.onended = () => {
      this.base64_items.shift();
      this.render_base64_items();
      this.save_base64_items();
      this.media = null;
      // Không đợi tick (0-500ms, lúc nhanh lúc chậm): nghỉ đúng một khoảng cố
      // định rồi phát câu kế tiếp nếu đã sẵn sàng.
      this.next_at = Date.now() + SENTENCE_GAP_MS;
      if (this.base64_items.length === 0) this.keep_alive.sleep();
      else setTimeout(this.play_next, SENTENCE_GAP_MS);
    };
    media.onerror = () => {
      console.error('Không phát được audio, bỏ qua câu này.');
      this.base64_items.shift();
      this.render_base64_items();
      this.save_base64_items();
      this.media = null;
    };
    this.media = media;
    this.start_media(media);
  };

  // Mọi lần phát (câu mới, phát tiếp sau tạm dừng) đều qua đây: bật luồng giữ
  // thức, đợi DAC thức rồi mới play(). Câu nối câu thì wake() xong ngay.
  this.start_media = (media) => {
    this.starting = media;
    this.set_play_button(true);
    this.keep_alive.wake().then(() => {
      // Bị huỷ trong lúc chờ: tạm dừng, xoá hết, hoặc câu lỗi đã bị bỏ qua.
      if (this.starting !== media || this.media !== media) return;
      this.starting = null;
      media.play().catch((e) => {
        // Trình duyệt chặn tự phát khi người dùng chưa tương tác với trang.
        console.error(e);
        this.set_play_button(false);
        this.keep_alive.sleep();
        this.set_status('Bấm nút phát để bắt đầu.');
      });
    });
  };

  this.set_play_button = (playing) => {
    this.playPauseEl.classList.toggle('pause', playing);
    this.playPauseEl.classList.toggle('play', !playing);
  };

  this.set_status = (message) => {
    if (this.statusEl) this.statusEl.textContent = message || '';
  };

  this.escape_html = (text) => {
    const div = document.createElement('div');
    div.textContent = typeof text === 'string' ? text.trim() : '';
    return div.innerHTML;
  };

  this.render_queue = () => {
    if (!this.queueEl) return;
    this.queueEl.innerHTML = this.queue_texts
      .map((text) => '<p>' + this.escape_html(text) + '</p>')
      .join('');
    this.render_tabs();
  };

  this.render_tabs = () => {
    if (!this.tabsEl) return;
    const tabs = this.store.tabs();
    const active = this.store.activeId();
    // Không đổi gì thì không dựng lại: render_queue gọi hàm này mỗi câu, mà thay
    // DOM giữa hai lần nhấp sẽ làm hỏng nhấp đúp hoặc giữ lâu đang diễn ra.
    const signature = JSON.stringify([tabs, active, this.queue_texts.length]);
    if (signature === this.tabs_signature) return;
    this.tabs_signature = signature;
    // Dựng bằng DOM + textContent: tên tab do người dùng nhập, không được nối
    // vào innerHTML.
    const nodes = tabs.map((tab) => {
      const el = document.createElement('div');
      el.className = 'tab';
      el.setAttribute('role', 'tab');
      el.dataset.id = tab.id;
      el.setAttribute('aria-selected', tab.id === active ? 'true' : 'false');
      el.tabIndex = tab.id === active ? 0 : -1;

      const name = document.createElement('span');
      name.className = 'tab-name';
      name.textContent = tab.name;
      el.appendChild(name);

      // Tab đang chọn lấy số từ bộ nhớ: storage có thể chưa kịp ghi lần cuối.
      const count = tab.id === active ? this.queue_texts.length : tab.queueLength;
      if (count > 0) {
        const badge = document.createElement('span');
        badge.className = 'tab-count';
        badge.textContent = String(count);
        el.appendChild(badge);
      }

      if (tabs.length > 1) {
        const close = document.createElement('button');
        close.type = 'button';
        close.className = 'tab-close';
        close.setAttribute('aria-label', 'Đóng tab');
        close.textContent = '\u00d7';
        el.appendChild(close);
      }
      return el;
    });

    const add = document.createElement('button');
    add.type = 'button';
    add.className = 'tab-add';
    add.setAttribute('aria-label', 'Thêm tab');
    add.textContent = '+';
    add.disabled = tabs.length >= TabStore.MAX_TABS;
    nodes.push(add);

    this.tabsEl.replaceChildren.apply(this.tabsEl, nodes);
  };

  this.render_base64_items = () => {
    if (!this.outputEl) return;
    const parts = this.base64_items.map(
      (item) => '<p>' + this.escape_html(item.text) + '</p>'
    );
    if (this.loading_text) {
      parts.push('<p class="dang-tai">' + this.escape_html(this.loading_text) + '</p>');
    }
    this.outputEl.innerHTML = parts.join('');
  };

  this.add = (text) => {
    // Thêm nội dung là có ý định nghe, kể cả ở tab vừa chuyển sang.
    this.held = false;
    this.queue_texts.push(text);
    this.render_queue();
    this.save_queue_texts();
  };

  this.has = () => this.queue_texts.length > 0;

  this.shift_queue = () => {
    const text = this.queue_texts.shift();
    this.render_queue();
    this.save_queue_texts();
    return text;
  };

  this.save_queue_texts = (text) => {
    const queue = (text ? [text] : []).concat(this.queue_texts);
    this.store.setQueue(this.store.activeId(), queue);
  };

  this.load_queue_texts = () => {
    this.queue_texts = this.store.getQueue(this.store.activeId());
    this.render_queue();
  };

  this.save_base64_items = () => {
    // TabStore tự nuốt lỗi ghi (hết dung lượng): hàng đợi trong bộ nhớ vẫn chạy.
    this.store.setItems(this.store.activeId(), this.base64_items);
  };

  this.load_base64_items = () => {
    this.base64_items = this.store.getItems(this.store.activeId());
    this.render_base64_items();
  };

  this.text_to_speech = (text, signal) => postJson('/api/tts', { text: text }, signal);

  this.toggle_play_pause = () => {
    if (this.held) {
      // Đặt TRƯỚC kiểm tra media: sau khi chuyển tab chưa có media nào cả.
      this.held = false;
      this.play_next();
      return;
    }
    if (!this.media) return;
    if (this.starting === this.media) {
      // Đang chờ warm-up, chưa phát: bấm lần nữa là huỷ.
      this.starting = null;
      this.keep_alive.sleep();
      this.set_play_button(false);
    } else if (this.media.paused) {
      this.start_media(this.media);
    } else {
      this.media.pause();
    }
  };

  // Bỏ lời gọi TTS đang bay: tăng generation để phản hồi về muộn bị bỏ qua, và
  // huỷ luôn request để không có hai lời gọi chạy chồng nhau (lời gọi cũ của tab
  // trước + lời gọi mới của tab vừa chuyển sang).
  this.invalidate_inflight = () => {
    this.generation += 1;
    if (this.abort) this.abort.abort();
    this.abort = null;
    this.loading = false;
    this.loading_text = null;
  };

  // Gỡ handler TRƯỚC khi dừng: sự kiện ended đến muộn sẽ shift() nhầm vào hàng
  // đợi của tab mới.
  this.detach_media = () => {
    if (this.media) {
      this.media.onplay = null;
      this.media.onpause = null;
      this.media.onended = null;
      this.media.onerror = null;
      this.media.pause();
    }
    this.media = null;
    this.starting = null;
    this.next_at = 0;
    this.keep_alive.sleep();
    this.set_play_button(false);
  };

  // Nạp tab đang chọn của store vào bộ nhớ và vẽ lại.
  this.load_active_tab = () => {
    this.base64_items = this.store.getItems(this.store.activeId());
    this.queue_texts = this.store.getQueue(this.store.activeId());
    this.held = true;
    this.set_status('');
    this.render_base64_items();
    this.render_queue();
  };

  this.switch_tab = (id) => {
    if (id === this.store.activeId()) return false;
    if (!this.store.tabs().some((tab) => tab.id === id)) return false;

    const old = this.store.activeId();
    this.detach_media();
    // Trả mọi thứ chưa đọc về đầu hàng đợi tab cũ, kể cả câu đang tải; phản hồi
    // của nó về sau sẽ bị generation chặn lại nên không bị nhân đôi.
    this.store.setQueue(old, TabStore.mergeUnread(this.base64_items, this.loading_text, this.queue_texts));
    // Chỉ tab đang chọn giữ audio base64, kẻo mọi tab cộng lại chạm hạn mức
    // localStorage. Quay lại thì gọi lại /api/tts (server có cache đĩa nên rẻ).
    this.store.setItems(old, []);
    this.invalidate_inflight();
    this.backoff_until = 0;
    this.store.setActive(id);
    this.load_active_tab();
    return true;
  };

  this.create_tab = () => {
    const id = this.store.create();
    if (!id) {
      this.set_status('Tối đa ' + TabStore.MAX_TABS + ' tab.');
      return false;
    }
    return this.switch_tab(id);
  };

  this.close_tab = (id) => {
    const isActive = id === this.store.activeId();
    if (isActive) {
      // Tab sắp bị xoá nên không trả câu về đâu; chỉ cần dừng sạch.
      this.detach_media();
      this.invalidate_inflight();
      this.backoff_until = 0;
    }
    const res = this.store.close(id);
    if (!res.closed) return false;
    if (isActive) this.load_active_tab();
    else this.render_tabs();
    return true;
  };

  this.rename_tab = (id, name) => {
    const ok = this.store.rename(id, name);
    this.render_tabs();
    return ok;
  };

  this.has_unread = (id) => {
    if (id === this.store.activeId()) {
      return this.queue_texts.length > 0 || this.base64_items.length > 0 || this.loading_text !== null;
    }
    return this.store.getQueue(id).length > 0;
  };

  this.add_event_play_pause = (ele) => {
    ele.addEventListener('click', this.toggle_play_pause);
    window.addEventListener('keydown', (e) => {
      // Space/Enter trên nút của thanh tab là để kích hoạt nút đó, không phải phát.
      if (e.target.tagName !== 'TEXTAREA' && !e.target.closest('#tabs') && e.code === 'Space') {
        e.preventDefault();
        this.toggle_play_pause();
      }
    });
  };

  this.add_event_next = (ele) => {
    ele.addEventListener('click', () => {
      if (!this.media) return;
      this.media.currentTime = this.media.duration;
      if (this.media.paused) this.media.play().catch((e) => console.error(e));
    });
  };

  this.add_event_remove_all = (ele) => {
    ele.addEventListener('click', () => {
      if (this.media && !this.media.paused) this.media.pause();
      this.media = null;
      this.starting = null;
      this.keep_alive.sleep();
      this.set_play_button(false);
      this.queue_texts = [];
      this.base64_items = [];
      this.backoff_until = 0;
      // Lời gọi đang bay mà về sau khi xoá hết sẽ bị bỏ qua, không còn sống lại.
      this.invalidate_inflight();
      this.save_base64_items();
      this.save_queue_texts();
      this.render_base64_items();
      this.render_queue();
      this.set_status('');
    });
  };
};

/* ---------- Sự kiện thanh tab ---------- */

const LONG_PRESS_MS = 600;

const bindTabBar = (runAudio, tabsEl) => {
  const askRename = (id) => {
    const current = runAudio.store.tabs().find((tab) => tab.id === id);
    if (!current) return;
    const name = window.prompt('Tên tab:', current.name);
    if (name) runAudio.rename_tab(id, name);
  };

  const focusActive = () => {
    const el = tabsEl.querySelector('.tab[aria-selected="true"]');
    if (el) el.focus();
  };

  let longPressTimer = null;
  // Sau khi giữ lâu để đổi tên, trình duyệt vẫn bắn click khi nhả tay: nuốt nó
  // để khỏi chuyển tab ngoài ý muốn.
  let swallowClick = false;

  tabsEl.addEventListener('click', (e) => {
    if (swallowClick) {
      swallowClick = false;
      return;
    }
    if (e.target.closest('.tab-add')) {
      runAudio.create_tab();
      focusActive();
      return;
    }
    const tabEl = e.target.closest('.tab');
    if (!tabEl) return;
    const id = tabEl.dataset.id;
    if (e.target.closest('.tab-close')) {
      if (runAudio.has_unread(id) && !window.confirm('Đóng tab này? Nội dung chưa đọc sẽ mất.')) return;
      runAudio.close_tab(id);
      focusActive();
      return;
    }
    runAudio.switch_tab(id);
    focusActive();
  });

  tabsEl.addEventListener('dblclick', (e) => {
    const tabEl = e.target.closest('.tab');
    if (tabEl && !e.target.closest('.tab-close')) askRename(tabEl.dataset.id);
  });

  const cancelLongPress = () => {
    clearTimeout(longPressTimer);
    longPressTimer = null;
  };
  tabsEl.addEventListener('pointerdown', (e) => {
    const tabEl = e.target.closest('.tab');
    if (!tabEl || e.target.closest('.tab-close') || e.pointerType === 'mouse') return;
    cancelLongPress();
    longPressTimer = setTimeout(() => {
      longPressTimer = null;
      swallowClick = true;
      askRename(tabEl.dataset.id);
    }, LONG_PRESS_MS);
  });
  ['pointerup', 'pointerleave', 'pointercancel', 'pointermove'].forEach((type) =>
    tabsEl.addEventListener(type, cancelLongPress)
  );

  tabsEl.addEventListener('keydown', (e) => {
    const tabEl = e.target.closest('.tab');
    if (!tabEl) return;
    const ids = runAudio.store.tabs().map((tab) => tab.id);
    const index = ids.indexOf(tabEl.dataset.id);
    if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
      e.preventDefault();
      const next = ids[index + (e.key === 'ArrowRight' ? 1 : -1)];
      if (next) {
        runAudio.switch_tab(next);
        focusActive();
      }
    } else if (e.key === 'F2') {
      e.preventDefault();
      askRename(tabEl.dataset.id);
    }
  });
};

// Chặn của trình duyệt có thể ném ngay lúc truy cập window.localStorage (không chỉ
// lúc đọc/ghi); khi đó dùng storage rỗng để tab vẫn chạy trong bộ nhớ.
const safeStorage = () => {
  try {
    return window.localStorage;
  } catch (e) {
    console.error(e);
    return { getItem: () => null, setItem: () => {}, removeItem: () => {} };
  }
};

const runAudio = new RunAudio({
  playPauseEl: document.getElementById('playPause'),
  nextEl: document.getElementById('next'),
  removeAllEl: document.getElementById('remove_all'),
  outputEl: document.getElementById('output'),
  queueEl: document.getElementById('queue'),
  statusEl: document.getElementById('status'),
  tabsEl: document.getElementById('tabs'),
  store: TabStore.create(safeStorage()),
});
runAudio.run();
bindTabBar(runAudio, document.getElementById('tabs'));

const processText = (text) => {
  text
    .split('\n')
    .filter((block) => typeof block === 'string' && block.trim())
    .forEach((block) => runAudio.add(block));
};

const readTextFile = (file) => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onload = () => resolve(reader.result);
  reader.onerror = () => reject(reader.error);
  reader.readAsText(file);
});

document.getElementById('text_file').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  for (const file of files) {
    try {
      processText(await readTextFile(file));
    } catch (err) {
      console.error(err);
    }
  }
});

const textareaEl = document.getElementById('text_textarea');
const textareaBtnEl = document.getElementById('text_textarea_btn');
const wrapBtnEl = document.getElementById('wrap_btn');
const translateBtnEl = document.getElementById('translate_btn');
const statusEl = document.getElementById('status');

let translating = false;

const updateButtons = () => {
  const isEmpty = !textareaEl.value.trim();
  textareaBtnEl.disabled = isEmpty;
  wrapBtnEl.disabled = isEmpty;
  translateBtnEl.disabled = isEmpty || translating;
};

textareaEl.addEventListener('input', updateButtons);

wrapBtnEl.addEventListener('click', () => {
  // Sửa thẳng trong ô nhập để người dùng xem lại và chỉnh trước khi thêm.
  textareaEl.value = autoWrap(textareaEl.value);
  textareaEl.focus();
  updateButtons();
});

translateBtnEl.addEventListener('click', async () => {
  if (translating || !textareaEl.value.trim()) return;

  // Dịch cả đoạn một lần rồi thay thẳng trong ô nhập, giống nút "Xuống dòng":
  // người dùng xem lại bản dịch trước khi thêm vào hàng đợi, và phần đọc phía
  // sau không cần biết gì về việc đã dịch.
  translating = true;
  const label = translateBtnEl.textContent;
  translateBtnEl.textContent = 'Đang dịch…';
  updateButtons();
  if (statusEl) statusEl.textContent = 'Đang dịch sang tiếng Việt…';

  try {
    const res = await postJson('/api/translate', { text: textareaEl.value });
    textareaEl.value = res.text;
    if (statusEl) statusEl.textContent = 'Đã dịch xong. Xem lại trước khi thêm vào hàng đợi.';
  } catch (err) {
    // Giữ nguyên văn bản gốc: dịch hỏng thì vẫn nghe được bản tiếng Anh.
    if (statusEl) statusEl.textContent = err.message;
  } finally {
    translating = false;
    translateBtnEl.textContent = label;
    textareaEl.focus();
    updateButtons();
  }
});

textareaBtnEl.addEventListener('click', () => {
  processText(textareaEl.value);
  textareaEl.value = '';
  updateButtons();
});

// Phơi ra để kiểm thử tự động.
window.autoWrap = autoWrap;
