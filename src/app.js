(function () {
  "use strict";

  const STORAGE_KEY = "bodyos_studio_state_v1";
  const DAY_MS = 24 * 60 * 60 * 1000;
  const DATA = window.__BODYOS_DATA__;

  if (!DATA || !Array.isArray(DATA.domains) || !DATA.causalGraph || !Array.isArray(DATA.mythDrills)) {
    throw new Error("BodyOS Studio data payload is missing or corrupted.");
  }

  // Safe localStorage wrapper with in-memory fallback
  const SafeStorage = (function () {
    const memory = Object.create(null);
    function getItem(key) {
      try {
        return window.localStorage.getItem(key);
      } catch (err) {
        return Object.prototype.hasOwnProperty.call(memory, key) ? memory[key] : null;
      }
    }
    function setItem(key, value) {
      try {
        window.localStorage.setItem(key, value);
        return true;
      } catch (err) {
        memory[key] = String(value);
        return false;
      }
    }
    function removeItem(key) {
      try {
        window.localStorage.removeItem(key);
      } catch (err) {
        delete memory[key];
      }
    }
    return { getItem, setItem, removeItem };
  })();

  // Derived data lookups
  const DOMAINS = DATA.domains;
  const GRAPH = DATA.causalGraph;
  const MYTH_DRILLS = DATA.mythDrills;
  const DOMAIN_MAP = new Map();
  const AXIS_MAP = new Map();
  const TOPICS = [];
  const TOPIC_MAP = new Map();

  GRAPH.axes.forEach((ax) => AXIS_MAP.set(ax.id, ax));
  DOMAINS.forEach((dom) => {
    DOMAIN_MAP.set(dom.domain_id, dom);
    dom.topics.forEach((t) => {
      TOPICS.push(t);
      TOPIC_MAP.set(t.id, t);
    });
  });

  function createDefaultState() {
    return {
      version: 1,
      unlockedTopics: {},
      predictions: {},
      srsCards: {},
      srsStats: {
        answered: 0,
        correct: 0,
      },
      mythStats: {
        bestStreak: 0,
        totalAnswered: 0,
        totalCorrect: 0,
      },
      skipPredictionMode: false,
    };
  }

  function sanitizeState(raw) {
    const base = createDefaultState();
    if (!raw || typeof raw !== "object") return base;
    if (raw.unlockedTopics && typeof raw.unlockedTopics === "object") {
      Object.keys(raw.unlockedTopics).forEach((k) => {
        if (TOPIC_MAP.has(k) && raw.unlockedTopics[k]) base.unlockedTopics[k] = true;
      });
    }
    if (raw.predictions && typeof raw.predictions === "object") {
      Object.keys(raw.predictions).forEach((k) => {
        if (!TOPIC_MAP.has(k)) return;
        const p = raw.predictions[k];
        if (p && typeof p === "object") {
          base.predictions[k] = {
            selected: Number.isInteger(p.selected) ? p.selected : null,
            correct: Boolean(p.correct),
            skipped: Boolean(p.skipped),
            at: Number.isFinite(p.at) ? p.at : Date.now(),
          };
        }
      });
    }
    if (raw.srsCards && typeof raw.srsCards === "object") {
      Object.keys(raw.srsCards).forEach((k) => {
        if (!TOPIC_MAP.has(k)) return;
        const c = raw.srsCards[k];
        if (c && typeof c === "object") {
          base.srsCards[k] = {
            repetitions: Number.isFinite(c.repetitions) ? Math.max(0, Math.floor(c.repetitions)) : 0,
            interval: Number.isFinite(c.interval) ? Math.max(0, c.interval) : 0,
            easeFactor: Number.isFinite(c.easeFactor) ? Math.max(1.3, Math.min(3.5, c.easeFactor)) : 2.5,
            dueAt: Number.isFinite(c.dueAt) ? c.dueAt : 0,
            lastQuality: Number.isFinite(c.lastQuality) ? c.lastQuality : null,
          };
        }
      });
    }
    if (raw.srsStats && typeof raw.srsStats === "object") {
      base.srsStats.answered = Number.isFinite(raw.srsStats.answered) ? Math.max(0, Math.floor(raw.srsStats.answered)) : 0;
      base.srsStats.correct = Number.isFinite(raw.srsStats.correct) ? Math.max(0, Math.floor(raw.srsStats.correct)) : 0;
    }
    if (raw.mythStats && typeof raw.mythStats === "object") {
      base.mythStats.bestStreak = Number.isFinite(raw.mythStats.bestStreak) ? Math.max(0, Math.floor(raw.mythStats.bestStreak)) : 0;
      base.mythStats.totalAnswered = Number.isFinite(raw.mythStats.totalAnswered) ? Math.max(0, Math.floor(raw.mythStats.totalAnswered)) : 0;
      base.mythStats.totalCorrect = Number.isFinite(raw.mythStats.totalCorrect) ? Math.max(0, Math.floor(raw.mythStats.totalCorrect)) : 0;
    }
    base.skipPredictionMode = Boolean(raw.skipPredictionMode);
    return base;
  }

  function loadState() {
    try {
      const saved = SafeStorage.getItem(STORAGE_KEY);
      if (!saved) return createDefaultState();
      return sanitizeState(JSON.parse(saved));
    } catch (err) {
      return createDefaultState();
    }
  }

  let appState = loadState();

  function saveState() {
    SafeStorage.setItem(STORAGE_KEY, JSON.stringify(appState));
  }

  // Runtime UI state (non-persisted session state)
  const ui = {
    mode: "learn",
    selectedTopicId: TOPICS.length > 0 ? TOPICS[0].id : null,
    historyStack: [],
    filters: {
      domain: "all",
      axis: "all",
      tier: "all",
      search: "",
    },
    sim: {
      activeConstraints: new Set(["sleep_deprivation", "high_glycemic_upf", "chronic_stress"]),
      axisFilter: "all",
      activePresetId: null,
    },
    srs: {
      domainFilter: "all",
      practiceAhead: false,
      currentTopicId: null,
      answered: false,
      selectedOption: null,
      sessionDone: false,
      recentQueue: [],
    },
    myth: {
      deck: [],
      index: 0,
      score: 0,
      streak: 0,
      answered: false,
      selectedValid: null,
      finished: false,
    },
  };

  // Helper utilities
  function escapeHtml(str) {
    return String(str == null ? "" : str)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function clamp(num, min, max) {
    if (!Number.isFinite(num)) return min;
    return Math.min(max, Math.max(min, num));
  }

  function tierBadgeClass(tier) {
    if (tier === "Tier A") return "badge-tier-a";
    if (tier === "Tier B") return "badge-tier-b";
    if (tier === "Tier C") return "badge-tier-c";
    return "badge-myth";
  }

  function domainLabel(domainId) {
    const d = DOMAIN_MAP.get(domainId);
    return d ? d.domain_name : domainId;
  }

  function axisLabel(axisId) {
    const a = AXIS_MAP.get(axisId);
    return a ? a.label : axisId;
  }

  function shuffleArray(items) {
    const arr = items.slice();
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
    return arr;
  }

  function showToast(message, type) {
    const container = document.getElementById("toast-container");
    if (!container) return;
    while (container.children.length >= 2) {
      container.removeChild(container.firstChild);
    }
    const el = document.createElement("div");
    el.className = "toast" + (type ? " is-" + type : "");
    el.textContent = message;
    container.appendChild(el);
    window.setTimeout(() => {
      if (el.parentNode) el.parentNode.removeChild(el);
    }, 2800);
  }

  // Modal controls
  function openResetModal() {
    const modal = document.getElementById("app-modal");
    modal.hidden = false;
    document.getElementById("btn-modal-cancel").focus();
  }

  function closeResetModal() {
    document.getElementById("app-modal").hidden = true;
  }

  // Retention and Header stats
  function getDueTopicIds(domainFilter) {
    const now = Date.now();
    return TOPICS.filter((t) => {
      if (domainFilter && domainFilter !== "all" && t.domain !== domainFilter) return false;
      const card = appState.srsCards[t.id];
      if (!card) return true;
      return card.dueAt <= now;
    }).map((t) => t.id);
  }

  function computeRetentionPercent() {
    const masteredCount = TOPICS.filter((t) => {
      const c = appState.srsCards[t.id];
      return c && c.repetitions >= 1 && c.interval >= 3;
    }).length;
    const unlockedCount = Object.keys(appState.unlockedTopics).length;
    if (unlockedCount === 0 && appState.srsStats.answered === 0) return 0;
    const srsAcc = appState.srsStats.answered > 0 ? appState.srsStats.correct / appState.srsStats.answered : 0;
    const masteryRatio = masteredCount / TOPICS.length;
    if (masteredCount > 0 && appState.srsStats.answered > 0) {
      return Math.round((masteryRatio * 0.5 + srsAcc * 0.5) * 100);
    }
    if (appState.srsStats.answered > 0) return Math.round(srsAcc * 100);
    return Math.round((unlockedCount / TOPICS.length) * 35);
  }

  function updateHeaderStats() {
    const unlockedCount = Object.keys(appState.unlockedTopics).length;
    document.getElementById("stat-unlocked").textContent = unlockedCount + " / " + TOPICS.length;
    document.getElementById("stat-retention").textContent = computeRetentionPercent() + "%";
    document.getElementById("stat-best-streak").textContent = String(appState.mythStats.bestStreak);
    const dueAll = getDueTopicIds("all").length;
    document.getElementById("tab-srs-badge").textContent = String(dueAll);
  }

  // Tab switching
  function switchMode(modeName) {
    const validModes = ["learn", "sim", "srs", "myth"];
    if (!validModes.includes(modeName)) return;
    ui.mode = modeName;

    validModes.forEach((m) => {
      const btn = document.getElementById("tab-btn-" + m);
      const panel = document.getElementById("panel-" + m);
      const active = m === modeName;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
      panel.hidden = !active;
      panel.classList.toggle("is-active", active);
    });

    if (modeName === "sim") {
      renderSimulator();
    } else if (modeName === "srs") {
      renderSrsView();
    } else if (modeName === "myth") {
      renderMythView();
    } else {
      renderLearnList();
      renderLearnDetail();
    }
  }

  // Jump helper from causal links / SVG nodes / interventions / drills
  function jumpToTopic(topicId, pushHistory) {
    const target = TOPIC_MAP.get(topicId);
    if (!target) return;
    if (pushHistory && ui.mode === "learn" && ui.selectedTopicId && ui.selectedTopicId !== topicId) {
      ui.historyStack.push(ui.selectedTopicId);
    }
    // Clear filters if target would be hidden
    const visible = getFilteredTopics();
    if (!visible.some((t) => t.id === topicId)) {
      ui.filters.domain = "all";
      ui.filters.axis = "all";
      ui.filters.tier = "all";
      ui.filters.search = "";
      syncFilterControls();
    }
    ui.selectedTopicId = topicId;
    switchMode("learn");
    const detailPane = document.getElementById("topic-detail-pane");
    if (detailPane && typeof detailPane.scrollIntoView === "function" && window.innerWidth <= 820) {
      detailPane.scrollIntoView({ behavior: "smooth", block: "start" });
    }
  }

  function jumpToDomain(domainId) {
    ui.filters.domain = DOMAIN_MAP.has(domainId) ? domainId : "all";
    ui.filters.axis = "all";
    ui.filters.tier = "all";
    ui.filters.search = "";
    syncFilterControls();
    const list = getFilteredTopics();
    if (list.length > 0) {
      ui.selectedTopicId = list[0].id;
    }
    switchMode("learn");
    showToast("領域「" + domainLabel(domainId) + "」を表示しました", "success");
  }

  // =========================================================================
  // Mode 1: Predict-First Learning
  // =========================================================================
  function populateFilterOptions() {
    const domSelect = document.getElementById("filter-domain");
    const srsDomSelect = document.getElementById("srs-domain-filter");
    DOMAINS.forEach((d) => {
      const opt1 = document.createElement("option");
      opt1.value = d.domain_id;
      opt1.textContent = d.domain_name + "（" + d.topics.length + "）";
      domSelect.appendChild(opt1);

      const opt2 = document.createElement("option");
      opt2.value = d.domain_id;
      opt2.textContent = d.domain_name;
      srsDomSelect.appendChild(opt2);
    });

    const axisSelect = document.getElementById("filter-axis");
    const simAxisSelect = document.getElementById("sim-axis-select");
    GRAPH.axes.forEach((ax) => {
      const opt1 = document.createElement("option");
      opt1.value = ax.id;
      opt1.textContent = ax.label;
      axisSelect.appendChild(opt1);

      const opt2 = document.createElement("option");
      opt2.value = ax.id;
      opt2.textContent = ax.label;
      simAxisSelect.appendChild(opt2);
    });
  }

  function syncFilterControls() {
    document.getElementById("filter-domain").value = ui.filters.domain;
    document.getElementById("filter-axis").value = ui.filters.axis;
    document.getElementById("filter-tier").value = ui.filters.tier;
    document.getElementById("input-search").value = ui.filters.search;
    document.getElementById("toggle-skip-prediction").checked = appState.skipPredictionMode;
  }

  function getFilteredTopics() {
    const q = ui.filters.search.trim().toLowerCase();
    return TOPICS.filter((t) => {
      if (ui.filters.domain !== "all" && t.domain !== ui.filters.domain) return false;
      if (ui.filters.axis !== "all" && !t.axes.includes(ui.filters.axis)) return false;
      if (ui.filters.tier === "needs_primary_check") {
        if (t.verification_status !== "needs_primary_check") return false;
      } else if (ui.filters.tier !== "all" && t.evidence_tier !== ui.filters.tier) {
        return false;
      }
      if (q) {
        const haystack = [
          t.id,
          t.title,
          domainLabel(t.domain),
          t.summary_eli10,
          t.mechanism,
          t.source_ref,
          t.action_protocol.safe_range,
          t.pre_test.question,
          t.axes.map(axisLabel).join(" "),
        ]
          .join(" ")
          .toLowerCase();
        if (!haystack.includes(q)) return false;
      }
      return true;
    });
  }

  function renderLearnList() {
    const listEl = document.getElementById("topic-list");
    const emptyEl = document.getElementById("topic-list-empty");
    const filtered = getFilteredTopics();

    document.getElementById("learn-count-label").textContent = "表示中: " + filtered.length + " / " + TOPICS.length + " 件";
    listEl.innerHTML = "";

    if (filtered.length === 0) {
      emptyEl.hidden = false;
      return;
    }
    emptyEl.hidden = true;

    if (!filtered.some((t) => t.id === ui.selectedTopicId)) {
      ui.selectedTopicId = filtered[0].id;
    }

    const frag = document.createDocumentFragment();
    filtered.forEach((t) => {
      const li = document.createElement("li");
      const btn = document.createElement("button");
      const isSelected = t.id === ui.selectedTopicId;
      const isUnlocked = Boolean(appState.unlockedTopics[t.id]);
      btn.type = "button";
      btn.className = "topic-item-btn" + (isSelected ? " is-selected" : "");
      btn.setAttribute("role", "option");
      btn.setAttribute("aria-selected", isSelected ? "true" : "false");
      btn.dataset.topicId = t.id;

      const npcBadge =
        t.verification_status === "needs_primary_check"
          ? '<span class="badge badge-warn">要一次確認</span>'
          : "";

      btn.innerHTML =
        '<div class="topic-item-head">' +
        '<span class="topic-item-domain">' + escapeHtml(domainLabel(t.domain)) + '</span>' +
        '<span class="unlock-dot' + (isUnlocked ? " is-unlocked" : "") + '" title="' + (isUnlocked ? "解放済み" : "未解放") + '"></span>' +
        '</div>' +
        '<span class="topic-item-title">' + escapeHtml(t.title) + '</span>' +
        '<div class="topic-item-foot">' +
        '<span class="badge ' + tierBadgeClass(t.evidence_tier) + '">' + escapeHtml(t.evidence_tier) + '</span>' +
        npcBadge +
        '</div>';

      btn.addEventListener("click", () => {
        if (ui.selectedTopicId !== t.id) {
          ui.selectedTopicId = t.id;
          renderLearnList();
          renderLearnDetail();
          if (window.innerWidth <= 820) {
            document.getElementById("topic-detail-pane").scrollIntoView({ behavior: "smooth", block: "start" });
          }
        }
      });

      li.appendChild(btn);
      frag.appendChild(li);
    });
    listEl.appendChild(frag);
  }

  function renderLearnDetail() {
    const container = document.getElementById("topic-detail-content");
    const backBtn = document.getElementById("btn-history-back");
    const statusChip = document.getElementById("detail-status-chip");
    const topic = TOPIC_MAP.get(ui.selectedTopicId);

    backBtn.hidden = ui.historyStack.length === 0;

    if (!topic) {
      statusChip.textContent = "未選択";
      statusChip.className = "status-chip";
      container.innerHTML = '<p class="empty-state">表示できるトピックがありません。フィルタをクリアしてください。</p>';
      return;
    }

    const pred = appState.predictions[topic.id] || null;
    const isUnlocked = Boolean(appState.unlockedTopics[topic.id]) || appState.skipPredictionMode;

    statusChip.textContent = appState.unlockedTopics[topic.id] ? "解説解放済み" : appState.skipPredictionMode ? "スキップ表示中" : "予測待ち（ロック中）";
    statusChip.className = "status-chip" + (isUnlocked ? " is-unlocked" : "");

    const axisBadges = topic.axes
      .map((ax) => '<span class="badge badge-axis">' + escapeHtml(axisLabel(ax)) + '</span>')
      .join("");

    const vBadge =
      topic.verification_status === "needs_primary_check"
        ? '<span class="badge badge-warn">要一次情報確認（needs_primary_check）</span>'
        : '<span class="badge badge-neutral">標準枠組み確認済み</span>';

    const optLetters = ["A", "B", "C", "D"];
    const answered = pred !== null && pred.selected !== null;

    const optionsHtml = topic.pre_test.options
      .map((opt, idx) => {
        let cls = "option-btn";
        let disabledAttr = "";
        if (answered) {
          disabledAttr = " disabled";
          if (idx === topic.pre_test.correct) {
            cls += " is-correct";
          } else if (idx === pred.selected && !pred.correct) {
            cls += " is-wrong";
          }
        }
        return (
          '<button type="button" class="' + cls + '" data-opt-idx="' + idx + '"' + disabledAttr + '>' +
          '<span class="option-key">' + optLetters[idx] + '</span>' +
          '<span>' + escapeHtml(opt) + '</span>' +
          '</button>'
        );
      })
      .join("");

    let diagnosisHtml = "";
    if (answered) {
      diagnosisHtml =
        '<div class="diagnosis-banner ' + (pred.correct ? "is-correct" : "is-wrong") + '">' +
        '<div class="diagnosis-head">' +
        '<span>' + (pred.correct ? "予測と一致（正解）" : "予測とのズレを検出") + '</span>' +
        '<span class="badge ' + (topic.pre_test.mistake_type === "俗説トラップ" ? "badge-myth" : "badge-tier-b") + '">' +
        escapeHtml(topic.pre_test.mistake_type) +
        '</span>' +
        '</div>' +
        '<p class="diagnosis-text">' + escapeHtml(topic.pre_test.explanation) + '</p>' +
        '</div>';
    } else if (pred && pred.skipped) {
      diagnosisHtml =
        '<div class="diagnosis-banner">' +
        '<div class="diagnosis-head"><span>予測クイズをスキップして解説を表示中</span></div>' +
        '<p class="diagnosis-text">定着を高めるには、上から再度選択肢を選んで予測ズレを確認してみてください。</p>' +
        '</div>';
    }

    let bodyHtml = "";
    if (!isUnlocked) {
      bodyHtml =
        '<div class="locked-notice">' +
        '<span>解説セクションはロックされています。まず上の予測クイズに1問回答すると、「たとえ・作用機序・実践プロトコル・他領域への因果リンク」が解放されます。</span>' +
        '<button type="button" id="btn-skip-current-topic" class="btn btn-secondary btn-sm">今回はスキップして解放</button>' +
        '</div>';
    } else {
      const jumpButtonsHtml = topic.cross_links
        .map((refId) => {
          const refTopic = TOPIC_MAP.get(refId);
          if (!refTopic) return "";
          return (
            '<button type="button" class="jump-btn" data-jump-id="' + escapeHtml(refId) + '">' +
            '<span class="badge ' + tierBadgeClass(refTopic.evidence_tier) + '">' + escapeHtml(domainLabel(refTopic.domain)) + '</span>' +
            '<span>' + escapeHtml(refTopic.title) + ' →</span>' +
            '</button>'
          );
        })
        .join("");

      const p = topic.action_protocol;
      bodyHtml =
        '<div class="unlocked-sections">' +
        '<div class="detail-section">' +
        '<h3>小学生でもわかるたとえ</h3>' +
        '<p class="eli10-text">' + escapeHtml(topic.summary_eli10) + '</p>' +
        '</div>' +
        '<div class="detail-section">' +
        '<h3>作用機序と近年の知見</h3>' +
        '<p class="prose-text">' + escapeHtml(topic.mechanism) + '</p>' +
        '</div>' +
        '<div class="detail-section">' +
        '<h3>根拠・出典メモ</h3>' +
        '<div class="source-box' + (topic.verification_status === "needs_primary_check" ? " is-pending" : "") + '">' +
        escapeHtml(topic.source_ref) +
        '</div>' +
        '</div>' +
        '<div class="detail-section">' +
        '<h3>実践プロトコル <span class="badge ' + tierBadgeClass(p.evidence_tier) + '">プロトコル根拠: ' + escapeHtml(p.evidence_tier) + '</span></h3>' +
        '<div class="protocol-grid">' +
        '<div class="protocol-cell"><h4>安全域・推奨手順</h4><p>' + escapeHtml(p.safe_range) + '</p></div>' +
        '<div class="protocol-cell"><h4>禁忌・慎重対象</h4><p>' + escapeHtml(p.contraindications) + '</p></div>' +
        '<div class="protocol-cell"><h4>個人差要因</h4><p>' + escapeHtml(p.individual_variation) + '</p></div>' +
        '<div class="protocol-cell"><h4>受診の目安</h4><p>' + escapeHtml(p.medical_consultation) + '</p></div>' +
        '</div>' +
        '</div>' +
        '<div class="detail-section">' +
        '<h3>他領域への因果ジャンプ</h3>' +
        '<div class="cross-links-row">' + jumpButtonsHtml + '</div>' +
        '</div>' +
        '</div>';
    }

    container.innerHTML =
      '<div class="topic-meta-row">' +
      '<span class="topic-id-tag">' + escapeHtml(topic.id) + '</span>' +
      '<span class="badge badge-neutral">' + escapeHtml(domainLabel(topic.domain)) + '</span>' +
      '<span class="badge ' + tierBadgeClass(topic.evidence_tier) + '">' + escapeHtml(topic.evidence_tier) + '</span>' +
      vBadge +
      axisBadges +
      '</div>' +
      '<h2 class="topic-heading">' + escapeHtml(topic.title) + '</h2>' +
      '<div class="prediction-box">' +
      '<div class="prediction-head">' +
      '<span class="prediction-label">STEP 1 — 予測ファースト質問</span>' +
      '<span class="badge badge-neutral">' + escapeHtml(topic.pre_test.mistake_type) + '</span>' +
      '</div>' +
      '<p class="prediction-question">' + escapeHtml(topic.pre_test.question) + '</p>' +
      '<div class="options-list">' + optionsHtml + '</div>' +
      diagnosisHtml +
      '</div>' +
      bodyHtml;

    // Bind option clicks
    container.querySelectorAll("[data-opt-idx]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-opt-idx"));
        if (!Number.isInteger(idx)) return;
        const isCorrect = idx === topic.pre_test.correct;
        appState.predictions[topic.id] = {
          selected: idx,
          correct: isCorrect,
          skipped: false,
          at: Date.now(),
        };
        appState.unlockedTopics[topic.id] = true;
        saveState();
        updateHeaderStats();
        renderLearnList();
        renderLearnDetail();
        showToast(isCorrect ? "正解！解説と因果リンクを解放しました" : "予測ズレを記録しました。解説を確認しましょう", isCorrect ? "success" : "warn");
      });
    });

    const skipBtn = document.getElementById("btn-skip-current-topic");
    if (skipBtn) {
      skipBtn.addEventListener("click", () => {
        if (!appState.predictions[topic.id]) {
          appState.predictions[topic.id] = {
            selected: null,
            correct: false,
            skipped: true,
            at: Date.now(),
          };
        }
        appState.unlockedTopics[topic.id] = true;
        saveState();
        updateHeaderStats();
        renderLearnList();
        renderLearnDetail();
        showToast("解説を解放しました", "warn");
      });
    }

    container.querySelectorAll("[data-jump-id]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const jumpId = btn.getAttribute("data-jump-id");
        jumpToTopic(jumpId, true);
      });
    });
  }

  // =========================================================================
  // Mode 2: Causal Map & Constraint Simulator
  // =========================================================================
  function calculateSimulation() {
    const active = ui.sim.activeConstraints;
    const direct = {};
    GRAPH.nodes.forEach((n) => {
      direct[n.id] = Number(n.baseline_load) || 10;
    });

    GRAPH.constraints.forEach((c) => {
      if (!active.has(c.id)) return;
      Object.keys(c.domain_impacts).forEach((domId) => {
        direct[domId] = (direct[domId] || 0) + Number(c.domain_impacts[domId] || 0);
      });
    });

    // Edge propagation (single pass weighted excess over baseline)
    const prop = {};
    const activeEdgeIds = new Set();
    GRAPH.nodes.forEach((n) => {
      prop[n.id] = 0;
    });

    GRAPH.edges.forEach((e) => {
      const triggered = e.constraints.some((cid) => active.has(cid));
      if (triggered) {
        activeEdgeIds.add(e.id);
        const srcBase = (GRAPH.nodes.find((n) => n.id === e.source) || {}).baseline_load || 10;
        const srcExcess = Math.max(0, (direct[e.source] || 0) - srcBase);
        prop[e.target] = (prop[e.target] || 0) + srcExcess * Number(e.weight || 0.2);
      }
    });

    const scores = {};
    let totalScore = 0;
    GRAPH.nodes.forEach((n) => {
      const raw = (direct[n.id] || 0) + (prop[n.id] || 0) * 0.65;
      const val = Math.round(clamp(raw, 0, 100));
      scores[n.id] = val;
      totalScore += val;
    });

    const avgLoad = GRAPH.nodes.length > 0 ? totalScore / GRAPH.nodes.length : 0;
    const homeostasis = Math.round(clamp(100 - avgLoad, 0, 100));

    // Rank top 3 interventions
    const candidateMap = new Map();
    GRAPH.constraints.forEach((c) => {
      const isOn = active.has(c.id);
      if (!isOn && active.size > 0) return;
      c.interventions.forEach((iv) => {
        const domLoad = scores[iv.domain] || 0;
        const priorityScore = iv.base_priority + domLoad * 0.45 + (isOn ? 18 : 0);
        const existing = candidateMap.get(iv.id);
        if (!existing || priorityScore > existing.priorityScore) {
          candidateMap.set(iv.id, {
            id: iv.id,
            title: iv.title,
            domain: iv.domain,
            evidence_tier: iv.evidence_tier,
            summary: iv.summary,
            topic_id: iv.topic_id,
            priorityScore,
          });
        }
      });
    });

    const top3 = Array.from(candidateMap.values())
      .sort((a, b) => b.priorityScore - a.priorityScore)
      .slice(0, 3);

    return { scores, homeostasis, activeEdgeIds, top3 };
  }

  function loadColor(score) {
    if (score >= 60) return "hsl(6, 78%, 62%)";
    if (score >= 35) return "hsl(38, 92%, 56%)";
    return "hsl(156, 62%, 48%)";
  }

  function buildSimulatorControlsOnce() {
    const presetWrap = document.getElementById("sim-presets");
    presetWrap.innerHTML = "";
    GRAPH.presets.forEach((p) => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "btn btn-secondary btn-sm";
      btn.dataset.presetId = p.id;
      btn.title = p.description;
      btn.textContent = p.label;
      btn.addEventListener("click", () => {
        ui.sim.activeConstraints = new Set(p.active_constraints);
        ui.sim.activePresetId = p.id;
        renderSimulator();
        showToast("シナリオ「" + p.label + "」を適用しました", "success");
      });
      presetWrap.appendChild(btn);
    });

    const listWrap = document.getElementById("sim-constraints-list");
    listWrap.innerHTML = "";
    GRAPH.constraints.forEach((c) => {
      const label = document.createElement("label");
      label.className = "constraint-toggle";
      label.htmlFor = "constraint-cb-" + c.id;

      const info = document.createElement("span");
      info.className = "constraint-info";
      info.innerHTML =
        '<span class="constraint-name">' + escapeHtml(c.label) + '</span>' +
        '<span class="constraint-desc">' + escapeHtml(c.short_desc) + '</span>';

      const cb = document.createElement("input");
      cb.type = "checkbox";
      cb.id = "constraint-cb-" + c.id;
      cb.className = "switch-input";
      cb.dataset.constraintId = c.id;
      cb.addEventListener("change", () => {
        if (cb.checked) {
          ui.sim.activeConstraints.add(c.id);
        } else {
          ui.sim.activeConstraints.delete(c.id);
        }
        ui.sim.activePresetId = null;
        renderSimulator();
      });

      const track = document.createElement("span");
      track.className = "switch-track";
      track.setAttribute("aria-hidden", "true");

      label.appendChild(info);
      label.appendChild(cb);
      label.appendChild(track);
      listWrap.appendChild(label);
    });
  }

  function renderCausalSvg(simResult) {
    const svg = document.getElementById("causal-svg");
    const ns = "http://www.w3.org/2000/svg";
    svg.innerHTML = "";

    const defs = document.createElementNS(ns, "defs");
    function addMarker(id, color) {
      const m = document.createElementNS(ns, "marker");
      m.setAttribute("id", id);
      m.setAttribute("viewBox", "0 0 10 10");
      m.setAttribute("refX", "9");
      m.setAttribute("refY", "5");
      m.setAttribute("markerWidth", "6");
      m.setAttribute("markerHeight", "6");
      m.setAttribute("orient", "auto-start-reverse");
      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", "M 0 1 L 10 5 L 0 9 z");
      path.setAttribute("fill", color);
      m.appendChild(path);
      defs.appendChild(m);
    }
    addMarker("arrow-dim", "hsl(214, 18%, 38%)");
    addMarker("arrow-active", "hsl(20, 88%, 62%)");
    addMarker("arrow-axis", "hsl(174, 72%, 46%)");
    svg.appendChild(defs);

    const nodeLookup = new Map();
    GRAPH.nodes.forEach((n) => nodeLookup.set(n.id, n));

    const edgeLayer = document.createElementNS(ns, "g");
    const r = 46;
    GRAPH.edges.forEach((e, idx) => {
      const s = nodeLookup.get(e.source);
      const t = nodeLookup.get(e.target);
      if (!s || !t) return;

      const dx = t.x - s.x;
      const dy = t.y - s.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ux = dx / dist;
      const uy = dy / dist;

      // Slight perpendicular curvature to avoid bidirectional overlap
      const curveSign = idx % 2 === 0 ? 1 : -1;
      const bend = 18 * curveSign;
      const nx = -uy * bend;
      const ny = ux * bend;

      const startX = s.x + ux * (r + 2);
      const startY = s.y + uy * (r + 2);
      const endX = t.x - ux * (r + 6);
      const endY = t.y - uy * (r + 6);
      const cx = (startX + endX) / 2 + nx;
      const cy = (startY + endY) / 2 + ny;

      const path = document.createElementNS(ns, "path");
      path.setAttribute("d", "M " + startX.toFixed(1) + " " + startY.toFixed(1) + " Q " + cx.toFixed(1) + " " + cy.toFixed(1) + " " + endX.toFixed(1) + " " + endY.toFixed(1));
      const isActive = simResult.activeEdgeIds.has(e.id);
      const matchesAxis = ui.sim.axisFilter === "all" || e.axis === ui.sim.axisFilter;

      let cls = "causal-edge";
      let marker = "url(#arrow-dim)";
      if (ui.sim.axisFilter !== "all" && !matchesAxis) {
        cls += " is-dimmed";
      } else if (isActive) {
        cls += " is-active";
        marker = "url(#arrow-active)";
      } else if (ui.sim.axisFilter !== "all" && matchesAxis) {
        cls += " is-axis-focus";
        marker = "url(#arrow-axis)";
      }
      path.setAttribute("class", cls);
      path.setAttribute("marker-end", marker);
      const title = document.createElementNS(ns, "title");
      title.textContent = e.label + "（軸：" + axisLabel(e.axis) + "）";
      path.appendChild(title);
      edgeLayer.appendChild(path);
    });
    svg.appendChild(edgeLayer);

    const nodeLayer = document.createElementNS(ns, "g");
    const circ = 2 * Math.PI * 39;
    GRAPH.nodes.forEach((n) => {
      const score = simResult.scores[n.id] || 0;
      const color = loadColor(score);

      const g = document.createElementNS(ns, "g");
      g.setAttribute("class", "causal-node");
      g.setAttribute("role", "button");
      g.setAttribute("tabindex", "0");
      g.setAttribute("data-node-domain", n.id);
      g.setAttribute("aria-label", n.label + " 負荷スコア " + score + "。クリックで学習モードへ移動");

      const bg = document.createElementNS(ns, "circle");
      bg.setAttribute("class", "causal-node-bg");
      bg.setAttribute("cx", String(n.x));
      bg.setAttribute("cy", String(n.y));
      bg.setAttribute("r", String(r));

      const track = document.createElementNS(ns, "circle");
      track.setAttribute("class", "causal-node-track");
      track.setAttribute("cx", String(n.x));
      track.setAttribute("cy", String(n.y));
      track.setAttribute("r", "39");

      const ring = document.createElementNS(ns, "circle");
      ring.setAttribute("class", "causal-node-ring");
      ring.setAttribute("cx", String(n.x));
      ring.setAttribute("cy", String(n.y));
      ring.setAttribute("r", "39");
      ring.setAttribute("stroke", color);
      ring.setAttribute("stroke-dasharray", circ.toFixed(1));
      ring.setAttribute("stroke-dashoffset", (circ * (1 - score / 100)).toFixed(1));
      ring.setAttribute("transform", "rotate(-90 " + n.x + " " + n.y + ")");

      const labelText = document.createElementNS(ns, "text");
      labelText.setAttribute("class", "causal-node-label");
      labelText.setAttribute("x", String(n.x));
      labelText.setAttribute("y", String(n.y - 3));
      labelText.textContent = n.short_label;

      const scoreText = document.createElementNS(ns, "text");
      scoreText.setAttribute("class", "causal-node-score");
      scoreText.setAttribute("x", String(n.x));
      scoreText.setAttribute("y", String(n.y + 17));
      scoreText.setAttribute("fill", color);
      scoreText.textContent = String(score);

      g.appendChild(bg);
      g.appendChild(track);
      g.appendChild(ring);
      g.appendChild(labelText);
      g.appendChild(scoreText);

      const handleActivate = () => jumpToDomain(n.id);
      g.addEventListener("click", handleActivate);
      g.addEventListener("keydown", (ev) => {
        if (ev.key === "Enter" || ev.key === " ") {
          ev.preventDefault();
          handleActivate();
        }
      });

      nodeLayer.appendChild(g);
    });
    svg.appendChild(nodeLayer);
  }

  function renderSimulator() {
    const simResult = calculateSimulation();

    // Update constraint checkboxes
    GRAPH.constraints.forEach((c) => {
      const cb = document.getElementById("constraint-cb-" + c.id);
      if (cb) {
        const isOn = ui.sim.activeConstraints.has(c.id);
        cb.checked = isOn;
        if (cb.parentElement) cb.parentElement.classList.toggle("is-on", isOn);
      }
    });

    // Update preset active styles
    document.querySelectorAll("[data-preset-id]").forEach((btn) => {
      const active = btn.getAttribute("data-preset-id") === ui.sim.activePresetId;
      btn.classList.toggle("btn-primary", active);
      btn.classList.toggle("btn-secondary", !active);
    });

    // Update homeostasis readout
    const scoreEl = document.getElementById("sim-homeostasis-score");
    const barEl = document.getElementById("sim-homeostasis-bar");
    const bandEl = document.getElementById("sim-homeostasis-band");
    scoreEl.textContent = String(simResult.homeostasis);
    barEl.style.width = simResult.homeostasis + "%";

    if (simResult.homeostasis >= 70) {
      barEl.style.backgroundColor = "hsl(156, 62%, 48%)";
      bandEl.textContent = "安定域";
      bandEl.className = "band-chip band-good";
    } else if (simResult.homeostasis >= 45) {
      barEl.style.backgroundColor = "hsl(38, 92%, 56%)";
      bandEl.textContent = "注意域";
      bandEl.className = "band-chip band-caution";
    } else {
      barEl.style.backgroundColor = "hsl(6, 78%, 62%)";
      bandEl.textContent = "高負荷域";
      bandEl.className = "band-chip band-alert";
    }

    renderCausalSvg(simResult);

    // Top 3 interventions
    const ivSub = document.getElementById("sim-interventions-subtitle");
    ivSub.textContent =
      ui.sim.activeConstraints.size === 0
        ? "ベースライン維持のための優先基盤介入"
        : "有効な制約（" + ui.sim.activeConstraints.size + "件）と伝播負荷から算出した優先順";

    const ivList = document.getElementById("sim-top-interventions");
    ivList.innerHTML = "";
    simResult.top3.forEach((iv, i) => {
      const li = document.createElement("li");
      li.className = "intervention-item";
      li.innerHTML =
        '<div class="intervention-head">' +
        '<span class="rank-num">#' + (i + 1) + '</span>' +
        '<span class="badge ' + tierBadgeClass(iv.evidence_tier) + '">' + escapeHtml(iv.evidence_tier) + '</span>' +
        '<span class="badge badge-neutral">' + escapeHtml(domainLabel(iv.domain)) + '</span>' +
        '</div>' +
        '<div class="intervention-title">' + escapeHtml(iv.title) + '</div>' +
        '<p class="intervention-summary">' + escapeHtml(iv.summary) + '</p>' +
        '<div><button type="button" class="btn-link" data-iv-topic="' + escapeHtml(iv.topic_id) + '">該当トピックを詳しく見る →</button></div>';
      ivList.appendChild(li);
    });
    ivList.querySelectorAll("[data-iv-topic]").forEach((btn) => {
      btn.addEventListener("click", () => jumpToTopic(btn.getAttribute("data-iv-topic"), false));
    });

    // 9-domain score grid
    const grid = document.getElementById("sim-domain-scores");
    grid.innerHTML = "";
    GRAPH.nodes.forEach((n) => {
      const val = simResult.scores[n.id] || 0;
      const cell = document.createElement("button");
      cell.type = "button";
      cell.className = "domain-score-cell";
      cell.innerHTML =
        '<span class="ds-name">' + escapeHtml(n.short_label) + '</span>' +
        '<span class="ds-val tabular" style="color:' + loadColor(val) + '">' + val + '</span>';
      cell.addEventListener("click", () => jumpToDomain(n.id));
      grid.appendChild(cell);
    });
  }

  // =========================================================================
  // Mode 3: Spaced Repetition Quiz (SM-2 Simplified)
  // =========================================================================
  function calcNextSm2(card, quality) {
    // quality: 1 = もう一度, 3 = あやふや, 5 = 完璧
    const prev = card || { repetitions: 0, interval: 0, easeFactor: 2.5 };
    let reps = prev.repetitions;
    let interval = prev.interval;
    let ef = prev.easeFactor;

    if (quality < 3) {
      reps = 0;
      interval = 1;
      ef = Math.max(1.3, ef - 0.2);
    } else if (quality === 3) {
      reps = reps === 0 ? 1 : reps + 1;
      interval = reps === 1 ? 1 : Math.max(2, Math.round(interval * 1.4));
      ef = Math.max(1.3, ef - 0.08);
    } else {
      reps = reps + 1;
      if (reps === 1) interval = 3;
      else if (reps === 2) interval = 7;
      else interval = Math.round(interval * ef);
      ef = Math.min(3.5, ef + 0.1);
    }

    const dueAt = quality < 3 ? Date.now() + 10 * 60 * 1000 : Date.now() + interval * DAY_MS;
    return {
      repetitions: reps,
      interval: interval,
      easeFactor: Number(ef.toFixed(2)),
      dueAt: dueAt,
      lastQuality: quality,
    };
  }

  function intervalPreviewLabel(card, quality) {
    if (quality === 1) return "約10分後に再出題";
    const next = calcNextSm2(card, quality);
    return next.interval + "日後";
  }

  function pickNextSrsTopic() {
    const due = getDueTopicIds(ui.srs.domainFilter);
    if (due.length > 0) {
      ui.srs.sessionDone = false;
      const filteredDue = due.filter((id) => !ui.srs.recentQueue.includes(id));
      const pool = filteredDue.length > 0 ? filteredDue : due;
      return pool[0];
    }
    if (ui.srs.practiceAhead) {
      const pool = TOPICS.filter((t) => ui.srs.domainFilter === "all" || t.domain === ui.srs.domainFilter).map((t) => t.id);
      if (pool.length === 0) return null;
      const unrecent = pool.filter((id) => !ui.srs.recentQueue.includes(id));
      const src = unrecent.length > 0 ? unrecent : pool;
      return src[Math.floor(Math.random() * src.length)];
    }
    return null;
  }

  function renderSrsView() {
    const dueCount = getDueTopicIds(ui.srs.domainFilter).length;
    const masteredCount = TOPICS.filter((t) => {
      const c = appState.srsCards[t.id];
      return c && c.repetitions >= 1 && c.interval >= 3;
    }).length;
    const accuracy = appState.srsStats.answered > 0
      ? Math.round((appState.srsStats.correct / appState.srsStats.answered) * 100)
      : 0;

    document.getElementById("srs-due-count").textContent = String(dueCount);
    document.getElementById("srs-accuracy").textContent = accuracy + "%";
    document.getElementById("srs-mastered-count").textContent = masteredCount + " / " + TOPICS.length;
    document.getElementById("btn-srs-practice-ahead").classList.toggle("btn-primary", ui.srs.practiceAhead);

    const container = document.getElementById("srs-card-container");

    if (!ui.srs.currentTopicId || (!ui.srs.practiceAhead && ui.srs.answered === false && !getDueTopicIds(ui.srs.domainFilter).includes(ui.srs.currentTopicId))) {
      ui.srs.currentTopicId = pickNextSrsTopic();
      ui.srs.answered = false;
      ui.srs.selectedOption = null;
    }

    if (!ui.srs.currentTopicId) {
      container.innerHTML =
        '<div class="summary-center">' +
        '<h3>復習待ちのカードはすべて完了しました</h3>' +
        '<p>現在のフィルタ領域に期限到来カードはありません。次回予定日まで待つか、前倒し復習モードで演習を続けられます。</p>' +
        '<button type="button" id="btn-srs-start-ahead" class="btn btn-primary">前倒し復習を始める</button>' +
        '</div>';
      document.getElementById("btn-srs-start-ahead").addEventListener("click", () => {
        ui.srs.practiceAhead = true;
        ui.srs.currentTopicId = pickNextSrsTopic();
        ui.srs.answered = false;
        ui.srs.selectedOption = null;
        renderSrsView();
      });
      return;
    }

    const topic = TOPIC_MAP.get(ui.srs.currentTopicId);
    const card = appState.srsCards[topic.id] || null;
    const optLetters = ["A", "B", "C", "D"];

    const optionsHtml = topic.pre_test.options
      .map((opt, idx) => {
        let cls = "option-btn";
        let disabledAttr = "";
        if (ui.srs.answered) {
          disabledAttr = " disabled";
          if (idx === topic.pre_test.correct) cls += " is-correct";
          else if (idx === ui.srs.selectedOption && idx !== topic.pre_test.correct) cls += " is-wrong";
        }
        return (
          '<button type="button" class="' + cls + '" data-srs-opt="' + idx + '"' + disabledAttr + '>' +
          '<span class="option-key">' + optLetters[idx] + '</span>' +
          '<span>' + escapeHtml(opt) + '</span>' +
          '</button>'
        );
      })
      .join("");

    let afterHtml = "";
    if (ui.srs.answered) {
      const isCorrect = ui.srs.selectedOption === topic.pre_test.correct;
      afterHtml =
        '<div class="diagnosis-banner ' + (isCorrect ? "is-correct" : "is-wrong") + '">' +
        '<div class="diagnosis-head">' +
        '<span>' + (isCorrect ? "正解！" : "不正解 — ズレを修正") + '</span>' +
        '<span class="badge ' + (topic.pre_test.mistake_type === "俗説トラップ" ? "badge-myth" : "badge-tier-b") + '">' +
        escapeHtml(topic.pre_test.mistake_type) +
        '</span>' +
        '</div>' +
        '<p class="diagnosis-text">' + escapeHtml(topic.pre_test.explanation) + '</p>' +
        '</div>' +
        '<div class="rating-row">' +
        '<p class="rating-prompt">手応えを選択して次回出題間隔をスケジュール：</p>' +
        '<div class="rating-buttons">' +
        '<button type="button" class="rating-btn rating-again" data-srs-rate="1"><strong>もう一度</strong><span>' + intervalPreviewLabel(card, 1) + '</span></button>' +
        '<button type="button" class="rating-btn rating-fuzzy" data-srs-rate="3"><strong>あやふや</strong><span>' + intervalPreviewLabel(card, 3) + '</span></button>' +
        '<button type="button" class="rating-btn rating-perfect" data-srs-rate="5"><strong>完璧</strong><span>' + intervalPreviewLabel(card, 5) + '</span></button>' +
        '</div>' +
        '</div>' +
        '<div class="quiz-footer-row">' +
        '<button type="button" class="btn-link" id="btn-srs-open-topic">解説ページを開く →</button>' +
        '<span class="meta-text tabular">現在間隔: ' + (card ? card.interval : 0) + '日 / EF ' + (card ? card.easeFactor : 2.5) + '</span>' +
        '</div>';
    }

    container.innerHTML =
      '<div class="quiz-meta">' +
      '<span class="badge badge-neutral">' + escapeHtml(domainLabel(topic.domain)) + '</span>' +
      '<span class="badge ' + tierBadgeClass(topic.evidence_tier) + '">' + escapeHtml(topic.evidence_tier) + '</span>' +
      '<span class="badge badge-neutral">' + (card ? "復習回数: " + card.repetitions : "新規カード") + '</span>' +
      '</div>' +
      '<h3 class="quiz-question">' + escapeHtml(topic.pre_test.question) + '</h3>' +
      '<div class="options-list">' + optionsHtml + '</div>' +
      afterHtml;

    container.querySelectorAll("[data-srs-opt]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const idx = Number(btn.getAttribute("data-srs-opt"));
        ui.srs.selectedOption = idx;
        ui.srs.answered = true;
        appState.srsStats.answered += 1;
        if (idx === topic.pre_test.correct) {
          appState.srsStats.correct += 1;
        }
        appState.unlockedTopics[topic.id] = true;
        saveState();
        updateHeaderStats();
        renderSrsView();
      });
    });

    container.querySelectorAll("[data-srs-rate]").forEach((btn) => {
      btn.addEventListener("click", () => {
        const quality = Number(btn.getAttribute("data-srs-rate"));
        appState.srsCards[topic.id] = calcNextSm2(appState.srsCards[topic.id], quality);
        ui.srs.recentQueue.push(topic.id);
        if (ui.srs.recentQueue.length > 6) ui.srs.recentQueue.shift();
        saveState();
        updateHeaderStats();
        ui.srs.currentTopicId = pickNextSrsTopic();
        ui.srs.answered = false;
        ui.srs.selectedOption = null;
        renderSrsView();
        showToast("次回出題間隔を更新しました（" + (quality === 1 ? "約10分後" : appState.srsCards[topic.id].interval + "日後") + "）", "success");
      });
    });

    const openTopicBtn = document.getElementById("btn-srs-open-topic");
    if (openTopicBtn) {
      openTopicBtn.addEventListener("click", () => jumpToTopic(topic.id, false));
    }
  }

  // =========================================================================
  // Mode 4: Myth Crusher Rapid Drill
  // =========================================================================
  function initMythDeck() {
    ui.myth.deck = shuffleArray(MYTH_DRILLS);
    ui.myth.index = 0;
    ui.myth.score = 0;
    ui.myth.streak = 0;
    ui.myth.answered = false;
    ui.myth.selectedValid = null;
    ui.myth.finished = false;
  }

  function renderMythView() {
    if (ui.myth.deck.length === 0) initMythDeck();

    const total = ui.myth.deck.length;
    document.getElementById("myth-score").textContent = String(ui.myth.score);
    document.getElementById("myth-streak").textContent = String(ui.myth.streak);
    document.getElementById("myth-best-streak").textContent = String(appState.mythStats.bestStreak);
    document.getElementById("myth-progress").textContent = ui.myth.finished
      ? total + " / " + total
      : (ui.myth.index + 1) + " / " + total;

    const container = document.getElementById("myth-card-container");

    if (ui.myth.finished) {
      const pct = total > 0 ? Math.round((ui.myth.score / total) * 100) : 0;
      container.innerHTML =
        '<div class="summary-center">' +
        '<h3>全' + total + '問クリア！</h3>' +
        '<p>今回の正答数：<strong>' + ui.myth.score + ' / ' + total + '（' + pct + '%）</strong><br />最高連続正解記録：<strong>' + appState.mythStats.bestStreak + ' 問</strong></p>' +
        '<button type="button" id="btn-myth-restart" class="btn btn-primary">シャッフルして再挑戦</button>' +
        '</div>';
      document.getElementById("btn-myth-restart").addEventListener("click", () => {
        initMythDeck();
        renderMythView();
      });
      return;
    }

    const item = ui.myth.deck[ui.myth.index];
    const disabledAttr = ui.myth.answered ? " disabled" : "";

    let feedbackHtml = "";
    if (ui.myth.answered) {
      const isCorrect = ui.myth.selectedValid === item.is_valid;
      feedbackHtml =
        '<div class="myth-feedback ' + (isCorrect ? "is-correct" : "is-wrong") + '">' +
        '<div class="diagnosis-head">' +
        '<span>' + (isCorrect ? "判定正解！" : "判定ミス — 要チェック") + '</span>' +
        '<span class="badge ' + tierBadgeClass(item.evidence_tier) + '">' +
        (item.is_valid ? "根拠あり（" + escapeHtml(item.evidence_tier) + "）" : "俗説・未承認（Myth）") +
        '</span>' +
        '</div>' +
        '<p class="diagnosis-text">' + escapeHtml(item.explanation) + '</p>' +
        '<div class="quiz-footer-row">' +
        '<button type="button" class="btn-link" id="btn-myth-open-topic">関連トピックを開く →</button>' +
        '<button type="button" class="btn btn-primary btn-sm" id="btn-myth-next">' +
        (ui.myth.index + 1 >= total ? "結果を見る" : "次の主張へ →") +
        '</button>' +
        '</div>' +
        '</div>';
    }

    container.innerHTML =
      '<div class="quiz-meta">' +
      '<span class="badge badge-neutral">' + escapeHtml(domainLabel(item.domain)) + '</span>' +
      '<span class="meta-text tabular">Q' + (ui.myth.index + 1) + ' / ' + total + '</span>' +
      '</div>' +
      '<div class="myth-claim-box">「' + escapeHtml(item.claim) + '」</div>' +
      '<div class="myth-actions">' +
      '<button type="button" id="btn-myth-valid" class="myth-choice-btn myth-choice-valid"' + disabledAttr + '>根拠あり（Tier A/B）</button>' +
      '<button type="button" id="btn-myth-false" class="myth-choice-btn myth-choice-myth"' + disabledAttr + '>俗説・未承認（Myth）</button>' +
      '</div>' +
      feedbackHtml;

    function answerMyth(choiceValid) {
      if (ui.myth.answered) return;
      ui.myth.selectedValid = choiceValid;
      ui.myth.answered = true;
      appState.mythStats.totalAnswered += 1;
      const isCorrect = choiceValid === item.is_valid;
      if (isCorrect) {
        ui.myth.score += 1;
        ui.myth.streak += 1;
        appState.mythStats.totalCorrect += 1;
        if (ui.myth.streak > appState.mythStats.bestStreak) {
          appState.mythStats.bestStreak = ui.myth.streak;
        }
      } else {
        ui.myth.streak = 0;
      }
      saveState();
      updateHeaderStats();
      renderMythView();
    }

    document.getElementById("btn-myth-valid").addEventListener("click", () => answerMyth(true));
    document.getElementById("btn-myth-false").addEventListener("click", () => answerMyth(false));

    const nextBtn = document.getElementById("btn-myth-next");
    if (nextBtn) {
      nextBtn.addEventListener("click", () => {
        if (ui.myth.index + 1 >= total) {
          ui.myth.finished = true;
        } else {
          ui.myth.index += 1;
          ui.myth.answered = false;
          ui.myth.selectedValid = null;
        }
        renderMythView();
      });
    }

    const openTopicBtn = document.getElementById("btn-myth-open-topic");
    if (openTopicBtn) {
      openTopicBtn.addEventListener("click", () => jumpToTopic(item.related_topic_id, false));
    }
  }

  // =========================================================================
  // Export / Import / Reset
  // =========================================================================
  function exportLog() {
    try {
      const payload = {
        app: "BodyOS Studio",
        exportedAt: new Date().toISOString(),
        state: appState,
      };
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = "bodyos_studio_log_" + new Date().toISOString().slice(0, 10) + ".json";
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      showToast("学習ログをJSONファイルとして出力しました", "success");
    } catch (err) {
      showToast("ログ出力に失敗しました", "error");
    }
  }

  function importLogFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || ""));
        const candidate = parsed && parsed.state && typeof parsed.state === "object" ? parsed.state : parsed;
        if (!candidate || typeof candidate !== "object" || (!candidate.unlockedTopics && !candidate.srsCards && !candidate.mythStats)) {
          throw new Error("Invalid format");
        }
        appState = sanitizeState(candidate);
        saveState();
        updateHeaderStats();
        syncFilterControls();
        renderLearnList();
        renderLearnDetail();
        if (ui.mode === "srs") renderSrsView();
        if (ui.mode === "myth") renderMythView();
        showToast("学習ログを読み込みました", "success");
      } catch (err) {
        showToast("JSON形式が正しくありません。出力したログファイルを選択してください", "error");
      }
    };
    reader.onerror = () => showToast("ファイルの読み込みに失敗しました", "error");
    reader.readAsText(file, "UTF-8");
  }

  function resetAllData() {
    appState = createDefaultState();
    SafeStorage.removeItem(STORAGE_KEY);
    saveState();
    ui.historyStack = [];
    ui.srs.currentTopicId = null;
    ui.srs.answered = false;
    ui.srs.practiceAhead = false;
    ui.srs.recentQueue = [];
    initMythDeck();
    syncFilterControls();
    updateHeaderStats();
    renderLearnList();
    renderLearnDetail();
    if (ui.mode === "srs") renderSrsView();
    if (ui.mode === "myth") renderMythView();
    closeResetModal();
    showToast("学習ログをすべてリセットしました", "warn");
  }

  // Event wiring
  function bindEvents() {
    ["learn", "sim", "srs", "myth"].forEach((m) => {
      document.getElementById("tab-btn-" + m).addEventListener("click", () => switchMode(m));
    });

    document.getElementById("filter-domain").addEventListener("change", (ev) => {
      ui.filters.domain = ev.target.value;
      renderLearnList();
      renderLearnDetail();
    });
    document.getElementById("filter-axis").addEventListener("change", (ev) => {
      ui.filters.axis = ev.target.value;
      renderLearnList();
      renderLearnDetail();
    });
    document.getElementById("filter-tier").addEventListener("change", (ev) => {
      ui.filters.tier = ev.target.value;
      renderLearnList();
      renderLearnDetail();
    });
    document.getElementById("input-search").addEventListener("input", (ev) => {
      ui.filters.search = ev.target.value;
      renderLearnList();
      renderLearnDetail();
    });
    document.getElementById("btn-clear-filters").addEventListener("click", () => {
      ui.filters.domain = "all";
      ui.filters.axis = "all";
      ui.filters.tier = "all";
      ui.filters.search = "";
      syncFilterControls();
      renderLearnList();
      renderLearnDetail();
    });
    document.getElementById("toggle-skip-prediction").addEventListener("change", (ev) => {
      appState.skipPredictionMode = ev.target.checked;
      saveState();
      renderLearnDetail();
    });
    document.getElementById("btn-history-back").addEventListener("click", () => {
      if (ui.historyStack.length === 0) return;
      const prevId = ui.historyStack.pop();
      jumpToTopic(prevId, false);
    });
    document.getElementById("btn-detail-to-list").addEventListener("click", () => {
      document.getElementById("topic-list").scrollIntoView({ behavior: "smooth", block: "start" });
    });

    document.getElementById("sim-axis-select").addEventListener("change", (ev) => {
      ui.sim.axisFilter = ev.target.value;
      renderSimulator();
    });

    document.getElementById("srs-domain-filter").addEventListener("change", (ev) => {
      ui.srs.domainFilter = ev.target.value;
      ui.srs.currentTopicId = null;
      ui.srs.answered = false;
      renderSrsView();
    });
    document.getElementById("btn-srs-practice-ahead").addEventListener("click", () => {
      ui.srs.practiceAhead = !ui.srs.practiceAhead;
      ui.srs.currentTopicId = pickNextSrsTopic();
      ui.srs.answered = false;
      ui.srs.selectedOption = null;
      renderSrsView();
    });

    document.getElementById("btn-export-log").addEventListener("click", exportLog);
    const fileInput = document.getElementById("file-import-log");
    document.getElementById("btn-import-log").addEventListener("click", () => fileInput.click());
    fileInput.addEventListener("change", () => {
      if (fileInput.files && fileInput.files[0]) {
        importLogFile(fileInput.files[0]);
      }
      fileInput.value = "";
    });

    document.getElementById("btn-open-reset-modal").addEventListener("click", openResetModal);
    document.getElementById("btn-modal-cancel").addEventListener("click", closeResetModal);
    document.getElementById("btn-modal-confirm").addEventListener("click", resetAllData);
    document.getElementById("app-modal").addEventListener("click", (ev) => {
      if (ev.target.id === "app-modal") closeResetModal();
    });
    document.addEventListener("keydown", (ev) => {
      if (ev.key === "Escape" && !document.getElementById("app-modal").hidden) {
        closeResetModal();
      }
    });
  }

  function init() {
    populateFilterOptions();
    buildSimulatorControlsOnce();
    initMythDeck();
    syncFilterControls();
    bindEvents();
    updateHeaderStats();
    renderLearnList();
    renderLearnDetail();
    renderSimulator();
  }

  init();
})();
