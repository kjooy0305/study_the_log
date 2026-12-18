/* 대화 기록 보기 — 외부 라이브러리 없음. 데이터는 data/*.json (빌드 때 이미 가려진 상태). */
(function () {
  "use strict";

  var $ = function (id) { return document.getElementById(id); };
  var app = $("app"), listEl = $("list"), content = $("content"), searchEl = $("search");
  var state = { index: null, byId: {}, search: null, searchLoading: null, cache: {}, query: "", current: null,
                interim: false };
  try { state.interim = localStorage.getItem("log-interim") === "1"; } catch (e) {}

  // ───────── 도우미 ─────────
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;").replace(/'/g, "&#39;");
  }
  function el(tag, cls, html) {
    var e = document.createElement(tag);
    if (cls) e.className = cls;
    if (html != null) e.innerHTML = html;
    return e;
  }
  var KST = "Asia/Seoul";
  function fmtDate(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString("ko-KR", { timeZone: KST, year: "numeric", month: "long", day: "numeric" });
  }
  function fmtDay(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleDateString("ko-KR", { timeZone: KST, month: "long", day: "numeric", weekday: "short" });
  }
  function fmtTime(iso) {
    if (!iso) return "";
    return new Date(iso).toLocaleString("ko-KR", { timeZone: KST, month: "long", day: "numeric", hour: "numeric", minute: "2-digit" });
  }
  function dayKey(iso) {
    return new Date(iso).toLocaleDateString("en-CA", { timeZone: KST });
  }
  function getJSON(url) {
    return fetch(url, { cache: "no-cache" }).then(function (r) {
      if (!r.ok) throw new Error(url + " → " + r.status);
      return r.json();
    });
  }
  var REDACT = '<span class="redact" title="개인정보로 보여 가린 부분">@@@</span>';
  function redact(html) { return html.replace(/@@@/g, REDACT); }

  // ───────── 마크다운 (이스케이프 먼저, 그다음 변환) ─────────
  function inline(src) {
    var tokens = [];
    function hold(html) { tokens.push(html); return "\u0000" + (tokens.length - 1) + "\u0000"; }
    var s = esc(src);
    // 코드
    s = s.replace(/(`+)([^`\n]|[^`\n][\s\S]*?[^`\n])\1(?!`)/g, function (m, t, code) {
      return hold("<code>" + redact(code) + "</code>");
    });
    // [글](주소)
    s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)]+)\)/g, function (m, text, url) {
      return hold('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + redact(text) + "</a>");
    });
    // 맨 주소
    s = s.replace(/https?:\/\/[^\s<>"'`\u0000]+/g, function (url) {
      var tail = "";
      var m = url.match(/(?:&quot;|&#39;|&gt;|[.,;:!?)\]}*_]|[가-힣]+)+$/);
      if (m) {
        // 주소 끝에 붙은 문장부호·조사는 떼어 낸다 (닫는 괄호는 여는 괄호가 있을 때만 남김)
        tail = m[0]; url = url.slice(0, -tail.length);
        if (!url) return tail;
      }
      return hold('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + redact(url) + "</a>") + tail;
    });
    s = s.replace(/\*\*([^\s*](?:[^*\n]*?[^\s*])?)\*\*/g, "<strong>$1</strong>");
    s = s.replace(/(^|[^\w*])\*([^\s*](?:[^*\n]*?[^\s*])?)\*(?![\w*])/g, "$1<em>$2</em>");
    s = redact(s);
    return s.replace(/\u0000(\d+)\u0000/g, function (m, i) { return tokens[+i]; });
  }

  var RE_FENCE = /^(\s*)(`{3,}|~{3,})(.*)$/;
  var RE_HEAD = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/;
  var RE_HR = /^\s{0,3}([-*_])(?:\s*\1){2,}\s*$/;
  var RE_ITEM = /^(\s*)([-*+•]|\d{1,3}[.)])\s+(.*)$/;
  var RE_QUOTE = /^\s{0,3}&gt;|^\s{0,3}>/;
  var RE_TSEP = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/;

  function splitRow(line) {
    var t = line.trim();
    if (t.charAt(0) === "|") t = t.slice(1);
    if (t.charAt(t.length - 1) === "|" && t.charAt(t.length - 2) !== "\\") t = t.slice(0, -1);
    var cells = [], cur = "", inCode = false;
    for (var i = 0; i < t.length; i++) {
      var c = t.charAt(i);
      if (c === "\\" && t.charAt(i + 1) === "|") { cur += "|"; i++; continue; }
      if (c === "`") inCode = !inCode;
      if (c === "|" && !inCode) { cells.push(cur.trim()); cur = ""; continue; }
      cur += c;
    }
    cells.push(cur.trim());
    return cells;
  }

  function renderList(rows) {
    // rows: [{indent, ordered, text}]
    var out = "", stack = [];
    function closeTo(n) {
      while (stack.length > n) { var s = stack.pop(); out += "</li></" + (s.ordered ? "ol" : "ul") + ">"; }
    }
    rows.forEach(function (r) {
      while (stack.length && stack[stack.length - 1].indent > r.indent) closeTo(stack.length - 1);
      var top = stack[stack.length - 1];
      if (!top || top.indent < r.indent) {
        out += r.ordered ? (r.start && r.start !== 1 ? '<ol start="' + r.start + '">' : "<ol>") : "<ul>";
        stack.push({ indent: r.indent, ordered: r.ordered });
      } else if (top.ordered !== r.ordered) {
        closeTo(stack.length - 1);
        out += r.ordered ? "<ol>" : "<ul>";
        stack.push({ indent: r.indent, ordered: r.ordered });
      } else {
        out += "</li>";
      }
      out += "<li>" + r.text.split("\n").map(inline).join("<br>");
    });
    closeTo(0);
    return out;
  }

  function md(src) {
    var lines = String(src).replace(/\r\n?/g, "\n").split("\n");
    var out = [], i = 0, n = lines.length, m;
    function isBlockStart(k) {
      var l = lines[k];
      return RE_FENCE.test(l) || RE_HEAD.test(l) || RE_HR.test(l) || RE_ITEM.test(l) || /^\s{0,3}>/.test(l) ||
        (l.indexOf("|") >= 0 && k + 1 < n && RE_TSEP.test(lines[k + 1]) && lines[k + 1].indexOf("-") >= 0);
    }
    while (i < n) {
      var line = lines[i];
      if (!line.trim()) { i++; continue; }
      if ((m = RE_FENCE.exec(line))) {
        var fence = m[2].charAt(0), len = m[2].length, indent = m[1].length, buf = [];
        i++;
        while (i < n) {
          var c = /^(\s*)(`{3,}|~{3,})\s*$/.exec(lines[i]);
          if (c && c[2].charAt(0) === fence && c[2].length >= len) { i++; break; }
          buf.push(lines[i].slice(0, indent).trim() ? lines[i] : lines[i].slice(indent));
          i++;
        }
        out.push("<pre><code>" + redact(esc(buf.join("\n"))) + "</code></pre>");
        continue;
      }
      if ((m = RE_HEAD.exec(line))) {
        var lv = Math.min(5, m[1].length + 1);
        out.push("<h" + lv + ">" + inline(m[2]) + "</h" + lv + ">");
        i++; continue;
      }
      if (RE_HR.test(line)) { out.push("<hr>"); i++; continue; }
      if (line.indexOf("|") >= 0 && i + 1 < n && RE_TSEP.test(lines[i + 1]) && lines[i + 1].indexOf("-") >= 0) {
        var head = splitRow(line), rows = [];
        i += 2;
        while (i < n && lines[i].trim() && lines[i].indexOf("|") >= 0) { rows.push(splitRow(lines[i])); i++; }
        var h = "<div class=\"table-wrap\"><table><thead><tr>" + head.map(function (c) { return "<th>" + inline(c) + "</th>"; }).join("") + "</tr></thead><tbody>";
        rows.forEach(function (r) {
          h += "<tr>";
          for (var k = 0; k < head.length; k++) h += "<td>" + inline(r[k] == null ? "" : r[k]) + "</td>";
          h += "</tr>";
        });
        out.push(h + "</tbody></table></div>");
        continue;
      }
      if (/^\s{0,3}>/.test(line)) {
        var q = [];
        while (i < n && /^\s{0,3}>/.test(lines[i])) { q.push(lines[i].replace(/^\s{0,3}>\s?/, "")); i++; }
        out.push("<blockquote>" + md(q.join("\n")) + "</blockquote>");
        continue;
      }
      if (RE_ITEM.test(line)) {
        var items = [];
        while (i < n) {
          var l = lines[i], im = RE_ITEM.exec(l);
          if (im) {
            var ordered = /\d/.test(im[2]);
            items.push({ indent: im[1].replace(/\t/g, "    ").length, ordered: ordered,
                         start: ordered ? parseInt(im[2], 10) : 0, text: im[3] });
            i++; continue;
          }
          if (!l.trim()) {
            // 빈 줄 뒤에 목록이 이어지면 같은 목록으로 본다
            var k = i + 1;
            while (k < n && !lines[k].trim()) k++;
            if (k < n && (RE_ITEM.test(lines[k]) || /^\s{2,}\S/.test(lines[k])) && !RE_FENCE.test(lines[k])) { i = k; continue; }
            break;
          }
          if (/^\s+\S/.test(l) && !RE_FENCE.test(l)) { items[items.length - 1].text += "\n" + l.trim(); i++; continue; }
          if (isBlockStart(i)) break;
          items[items.length - 1].text += "\n" + l.trim(); i++;
        }
        // 들여쓰기를 단계로 정리
        out.push(renderList(items));
        continue;
      }
      var para = [line]; i++;
      while (i < n && lines[i].trim() && !isBlockStart(i)) { para.push(lines[i]); i++; }
      out.push("<p>" + para.map(inline).join("<br>") + "</p>");
    }
    return out.join("\n");
  }

  // 질문은 사람이 쓴 그대로 (줄바꿈 유지, 주소만 링크)
  function plain(src) {
    var s = esc(src), tokens = [];
    s = s.replace(/https?:\/\/[^\s<>"'`]+/g, function (url) {
      var tail = "", m = url.match(/(?:&quot;|&#39;|&gt;|[.,;:!?)\]}]|[가-힣]+)+$/);
      if (m) { tail = m[0]; url = url.slice(0, -tail.length); if (!url) return tail; }
      tokens.push('<a href="' + url + '" target="_blank" rel="noopener noreferrer">' + redact(url) + "</a>");
      return "\u0000" + (tokens.length - 1) + "\u0000" + tail;
    });
    return redact(s).replace(/\u0000(\d+)\u0000/g, function (m, i) { return tokens[+i]; });
  }

  // ───────── 목록 ─────────
  function itemHTML(s, snippet) {
    return '<a class="item' + (state.current === s.id ? " active" : "") + '" href="#' + s.id + '" data-id="' + s.id + '">' +
      '<div class="t">' + redact(esc(s.title || "(제목 없음)")) + "</div>" +
      (snippet ? '<div class="snip">' + snippet + "</div>" : "") +
      '<div class="m">' + (snippet != null ? esc(s.project) + " · " + esc(fmtDate(s.start)) : esc(new Date(s.start).toLocaleTimeString("ko-KR", { timeZone: KST, hour: "numeric", minute: "2-digit" }))) +
      " · 질문 " + s.questions + "</div></a>";
  }

  function renderTree() {
    var idx = state.index, groups = {}, order = [];
    idx.sessions.forEach(function (s) {
      if (!groups[s.project]) { groups[s.project] = []; order.push(s.project); }
      groups[s.project].push(s);
    });
    order.sort(function (a, b) { return groups[b].length - groups[a].length; });
    var openSaved = {};
    try { openSaved = JSON.parse(localStorage.getItem("log-open") || "{}"); } catch (e) {}
    var curProject = state.current && state.byId[state.current] ? state.byId[state.current].project : null;
    var html = '<div class="owner"><span>' + esc(idx.owner) + "</span><span>세션 " + idx.sessions.length + "개</span></div>";
    order.forEach(function (p, pi) {
      var open = openSaved[p] != null ? openSaved[p] : pi === 0;
      if (p === curProject) open = true;
      html += '<details class="proj" data-p="' + esc(p) + '"' + (open ? " open" : "") + "><summary>" + esc(p) +
        '<span class="count">' + groups[p].length + "</span></summary>";
      var last = "";
      groups[p].forEach(function (s) {
        var d = dayKey(s.start);
        if (d !== last) { html += '<div class="day">' + esc(fmtDay(s.start)) + "</div>"; last = d; }
        html += itemHTML(s);
      });
      html += "</details>";
    });
    listEl.className = "list";
    listEl.innerHTML = html;
    Array.prototype.forEach.call(listEl.querySelectorAll("details.proj"), function (d) {
      d.addEventListener("toggle", function () {
        try {
          var o = JSON.parse(localStorage.getItem("log-open") || "{}");
          o[d.dataset.p] = d.open; localStorage.setItem("log-open", JSON.stringify(o));
        } catch (e) {}
      });
    });
  }

  function terms(q) { return q.toLowerCase().split(/\s+/).filter(Boolean); }

  function renderSearch() {
    var q = state.query, ts = terms(q), idx = state.index;
    if (!ts.length) { renderTree(); return; }
    var res = [];
    idx.sessions.forEach(function (s) {
      var title = (s.title + " " + s.project).toLowerCase();
      var body = state.search ? (state.search[s.id] || "") : "";
      var ok = ts.every(function (t) { return title.indexOf(t) >= 0 || body.indexOf(t) >= 0; });
      if (!ok) return;
      var snip = "";
      if (body) {
        var pos = body.indexOf(ts[0]);
        if (pos >= 0) {
          var a = Math.max(0, pos - 24), part = body.slice(a, pos + ts[0].length + 60).replace(/\s+/g, " ");
          snip = (a > 0 ? "…" : "") + esc(part);
          ts.forEach(function (t) {
            snip = snip.split(esc(t)).join("<mark>" + esc(t) + "</mark>");
          });
        }
      }
      res.push(itemHTML(s, snip));
    });
    listEl.className = "list flat";
    listEl.innerHTML = '<div class="owner"><span>검색 결과</span><span>' + res.length + "개" +
      (state.search ? "" : " · 본문 불러오는 중") + "</span></div>" +
      (res.length ? res.join("") : '<div class="empty">찾는 내용이 없습니다. 다른 낱말로 검색해 보세요.</div>');
  }

  function ensureSearch() {
    if (state.search || state.searchLoading) return;
    state.searchLoading = getJSON("data/search.json").then(function (d) {
      state.search = d; if (state.query) renderSearch();
    }).catch(function () { state.searchLoading = null; });
  }

  // ───────── 본문 ─────────
  var TRIGGER = {
    task: "백그라운드 작업이 끝난 뒤 이어진 답",
    peer: "다른 세션의 메시지를 받은 뒤 이어진 답",
    compact: "대화가 길어져 요약된 뒤 이어진 답",
    resume: "사용 한도가 풀린 뒤 이어진 답"
  };

  function renderHome() {
    var t = state.index.totals, s = state.index.sessions;
    var first = s.length ? s[s.length - 1].start : "", last = s.length ? s[0].end : "";
    var html = '<section class="hero">' +
      "<h1>Claude Code 와 나눈 대화를<br>질문과 답만 남겨 모았습니다</h1>" +
      "<p>도구 실행, 파일 내용, 내부 추론은 빼고 내가 쓴 말과 Claude 가 쓴 답만 세션별로 정리했습니다.</p>" +
      '<p style="font-size:14px;color:var(--muted)">' + esc(fmtDate(first)) + " ~ " + esc(fmtDate(last)) + "</p></section>" +
      '<div class="stats">' +
      '<div class="stat"><b>' + t.sessions + "</b><span>세션</span></div>" +
      '<div class="stat"><b>' + t.questions + "</b><span>질문</span></div>" +
      '<div class="stat"><b>' + t.answers + "</b><span>답</span></div>" +
      '<div class="stat"><b>' + t.interim + "</b><span>중간 발언</span></div></div>" +
      '<div class="note">개인정보로 보이는 부분(이메일, 토큰, 다른 사람의 아이디·이름 등)은 ' + REDACT +
      " 로 바꿔 두었습니다. 가리기는 자료를 만들 때 적용되어, 이 사이트의 파일에는 원래 값이 들어 있지 않습니다.</div>" +
      '<h2 class="sec-title">최근 대화</h2><div class="recent">';
    s.slice(0, 8).forEach(function (x) {
      html += '<a href="#' + x.id + '"><div class="t">' + redact(esc(x.title)) + '</div><div class="m">' +
        esc(x.project) + " · " + esc(fmtTime(x.start)) + " · 질문 " + x.questions + "</div></a>";
    });
    content.innerHTML = html + "</div>";
    document.title = "대화 기록";
  }

  function answerBlock(p) {
    var h = '<div class="a">';
    h += '<div class="a-label"><b>Claude</b> · ' + esc(fmtTime(p.t)) +
      (TRIGGER[p.trigger] ? ' <span class="tag">' + TRIGGER[p.trigger] + "</span>" : "") + "</div>";
    if (p.interim && p.interim.length) {
      h += '<details class="interim"' + (state.interim ? " open" : "") + "><summary>중간 발언 " + p.interim.length + "개</summary>" +
        '<div class="interim-body">' + p.interim.map(function (x) {
          return '<div class="interim-item"><div class="md">' + md(x) + "</div></div>";
        }).join("") + "</div></details>";
    }
    return h + '<div class="md">' + md(p.answer) + "</div></div>";
  }

  function renderSession(meta, data, turnNo) {
    var turns = data.turns, nInterim = 0;
    turns.forEach(function (t) { t.parts.forEach(function (p) { nInterim += (p.interim || []).length; }); });
    var h = '<header class="s-head"><div class="chips"><span class="chip">' + esc(meta.project) + "</span>" +
      "<span>" + esc(fmtTime(meta.start)) + (dayKey(meta.start) !== dayKey(meta.end) ? " ~ " + esc(fmtTime(meta.end)) : "") + "</span>" +
      "<span>질문 " + meta.questions + " · 답 " + meta.answers + "</span></div>" +
      "<h1>" + redact(esc(meta.title)) + "</h1>" +
      '<div class="chips"><span class="sid">세션 ' + esc(meta.id) + "</span></div>" +
      '<div class="tools">' +
      '<button class="btn" id="interim-btn" type="button" aria-pressed="' + state.interim + '">중간 발언 보기' + (nInterim ? " (" + nInterim + ")" : "") + "</button>" +
      '<button class="btn" id="copy-btn" type="button">이 대화 링크 복사</button></div>';
    if (turns.length > 3) {
      h += '<details class="toc"><summary>질문 목차 (' + turns.length + "개)</summary><ol>" + turns.map(function (t, i) {
        var q = t.q.replace(/\s+/g, " ");
        return '<li><a href="#' + meta.id + "/" + (i + 1) + '">' + redact(esc(q.length > 80 ? q.slice(0, 80) + "…" : q)) + "</a></li>";
      }).join("") + "</ol></details>";
    }
    h += "</header>";
    turns.forEach(function (t, i) {
      var long = t.q.length > 900 || t.q.split("\n").length > 14;
      h += '<article class="turn" id="t' + (i + 1) + '"><div class="q"><div class="meta">' +
        '<a href="#' + meta.id + "/" + (i + 1) + '">Q' + (i + 1) + "</a> · " + esc(fmtTime(t.t)) +
        (t.kind === "telegram" ? '<span class="tag">텔레그램</span>' : t.kind === "sdk" ? '<span class="tag">스크립트 실행</span>' : "") +
        (t.interrupted ? '<span class="tag">중간에 멈춤</span>' : "") + "</div>" +
        '<div class="q-body' + (long ? " clamp" : "") + '">' + plain(t.q) + "</div>" +
        (long ? '<button class="more" type="button">전체 보기</button>' : "") + "</div>";
      if (t.parts.length) h += t.parts.map(answerBlock).join("");
      else h += '<div class="a-none">' + (t.interrupted ? "답이 나오기 전에 멈춘 질문입니다." : "글로 된 답이 없습니다.") + "</div>";
      h += "</article>";
    });
    content.innerHTML = h;
    document.title = meta.title + " · 대화 기록";

    $("interim-btn").addEventListener("click", function () {
      state.interim = !state.interim;
      try { localStorage.setItem("log-interim", state.interim ? "1" : "0"); } catch (e) {}
      this.setAttribute("aria-pressed", state.interim);
      Array.prototype.forEach.call(content.querySelectorAll("details.interim"), function (d) { d.open = state.interim; });
    });
    $("copy-btn").addEventListener("click", function () {
      var btn = this, url = location.href.split("#")[0] + "#" + meta.id;
      var done = function () { btn.textContent = "복사했습니다"; setTimeout(function () { btn.textContent = "이 대화 링크 복사"; }, 1600); };
      if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(url).then(done, function () { prompt("링크", url); });
      else prompt("링크", url);
    });
    Array.prototype.forEach.call(content.querySelectorAll(".more"), function (b) {
      b.addEventListener("click", function () {
        var body = b.previousElementSibling, on = body.classList.toggle("clamp");
        b.textContent = on ? "전체 보기" : "접기";
      });
    });

    var ts = terms(state.query), firstMark = null;
    if (ts.length) firstMark = highlight(content, ts);
    if (turnNo && $("t" + turnNo)) {
      var target = $("t" + turnNo);
      target.scrollIntoView();
      target.classList.add("flash");
      setTimeout(function () { target.classList.remove("flash"); }, 1500);
    } else if (firstMark) {
      var det = firstMark.closest("details");
      while (det) { det.open = true; det = det.parentElement && det.parentElement.closest("details"); }
      var cl = firstMark.closest(".clamp");
      if (cl) { cl.classList.remove("clamp"); if (cl.nextElementSibling) cl.nextElementSibling.textContent = "접기"; }
      firstMark.scrollIntoView({ block: "center" });
    } else {
      window.scrollTo(0, 0);
    }
  }

  function highlight(root, ts) {
    var walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, null), nodes = [], first = null, node;
    while ((node = walker.nextNode())) {
      if (node.parentElement && node.parentElement.closest(".s-head, .meta, .a-label, summary")) continue;
      nodes.push(node);
    }
    nodes.forEach(function (nd) {
      var text = nd.nodeValue, low = text.toLowerCase(), pos = 0, frag = null;
      while (true) {
        var best = -1, bl = 0;
        for (var i = 0; i < ts.length; i++) {
          var p = low.indexOf(ts[i], pos);
          if (p >= 0 && (best < 0 || p < best)) { best = p; bl = ts[i].length; }
        }
        if (best < 0) break;
        if (!frag) frag = document.createDocumentFragment();
        if (best > pos) frag.appendChild(document.createTextNode(text.slice(pos, best)));
        var mk = document.createElement("mark");
        mk.textContent = text.slice(best, best + bl);
        frag.appendChild(mk);
        if (!first) first = mk;
        pos = best + bl;
      }
      if (frag) {
        if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
        nd.parentNode.replaceChild(frag, nd);
      }
    });
    return first;
  }

  // ───────── 주소(#세션ID/질문번호) ─────────
  function route() {
    var h = decodeURIComponent(location.hash.replace(/^#/, "")), parts = h.split("/");
    var id = parts[0], turnNo = parseInt(parts[1], 10) || 0;
    var meta = state.byId[id];
    if (!meta) {
      state.current = null;
      app.dataset.view = "list";
      renderHome(); markActive();
      return;
    }
    var same = state.current === id && content.querySelector(".turn");
    state.current = id;
    app.dataset.view = "session";
    markActive();
    if (same) {
      if (turnNo && $("t" + turnNo)) $("t" + turnNo).scrollIntoView();
      return;
    }
    if (!state.cache[id]) content.innerHTML = '<div class="loading">불러오는 중…</div>';
    (state.cache[id] ? Promise.resolve(state.cache[id]) : getJSON("data/" + id + ".json")).then(function (d) {
      state.cache[id] = d;
      if (state.current === id) renderSession(meta, d, turnNo);
    }).catch(function (e) {
      content.innerHTML = '<div class="empty">이 대화를 불러오지 못했습니다. (' + esc(e.message) + ")</div>";
    });
  }

  function markActive() {
    Array.prototype.forEach.call(listEl.querySelectorAll(".item"), function (a) {
      var on = a.dataset.id === state.current;
      a.classList.toggle("active", on);
      if (on) {
        var d = a.closest("details");
        if (d && !d.open) d.open = true;
      }
    });
  }

  // ───────── 시작 ─────────
  var timer = null;
  searchEl.addEventListener("input", function () {
    clearTimeout(timer);
    timer = setTimeout(function () {
      state.query = searchEl.value.trim();
      if (state.query) ensureSearch();
      renderSearch();
    }, 120);
  });
  $("back-btn").addEventListener("click", function () {
    app.dataset.view = "list";
    history.pushState(null, "", location.pathname + location.search);
    state.current = null; markActive(); renderHome();
    window.scrollTo(0, 0);
  });
  $("home-link").addEventListener("click", function (e) {
    e.preventDefault();
    history.pushState(null, "", location.pathname + location.search);
    route(); window.scrollTo(0, 0);
  });
  $("theme-btn").addEventListener("click", function () {
    var root = document.documentElement;
    var dark = root.dataset.theme ? root.dataset.theme === "dark" : matchMedia("(prefers-color-scheme: dark)").matches;
    root.dataset.theme = dark ? "light" : "dark";
    try { localStorage.setItem("log-theme", root.dataset.theme); } catch (e) {}
  });
  var toTop = $("to-top");
  window.addEventListener("scroll", function () { toTop.hidden = window.scrollY < 900; }, { passive: true });
  toTop.addEventListener("click", function () { window.scrollTo({ top: 0, behavior: "smooth" }); });
  window.addEventListener("hashchange", route);
  window.addEventListener("popstate", route);

  getJSON("data/index.json").then(function (idx) {
    state.index = idx;
    idx.sessions.forEach(function (s) { state.byId[s.id] = s; });
    $("side-foot").innerHTML = "세션 " + idx.totals.sessions + " · 질문 " + idx.totals.questions + " · 답 " + idx.totals.answers +
      "<br>개인정보로 보이는 부분은 @@@ 로 가렸습니다.";
    var h = decodeURIComponent(location.hash.replace(/^#/, "")).split("/")[0];
    if (state.byId[h]) state.current = h;
    renderTree();
    route();
  }).catch(function (e) {
    content.innerHTML = '<div class="empty">목록을 불러오지 못했습니다. (' + esc(e.message) + ")</div>";
    app.dataset.view = "session";
  });
})();
