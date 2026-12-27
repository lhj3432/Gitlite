/* ============================================================
 * lint.js — 文件页的「顺手查一下」
 *
 * 打开一个仓库文件，除了上色，还想知道「这段内容本身立不立得住」：
 * 改坏的 package.json、漏了右括号的 js、没闭合的标签。
 * 这里只做**离线、零依赖、纯结构**的检查 —— 没有 parser 就没有真语法树，
 * 所以文案统一说「结构 / 括号」，不说「编译通过」。
 *
 * ══ 各语言查什么 ══
 *   json            严格 JSON.parse，报出位置与大致原因
 *   json5/jsonc     允许注释 / 单引号 / 无引号键 / 尾逗号之后再 parse
 *   js/ts/java/c…   括号配对（跳过字符串、注释、模板串）
 *   html/xml        标签配对（跳过注释、CDATA、doctype、自闭合与空元素）
 *   yaml            缩进里不许出现制表符
 *   markdown        代码围栏 ``` 是否成对
 *   css/scss        括号配对（@media 这类块同样按括号算）
 *
 * ══ 为什么不做「真语法」 ══
 * 包里没有 acorn/babel 之类；引一份进来首屏就多几百 KB，而这里要回答的
 * 问题九成是「括号/引号/逗号漏了」。真要编译级检查，那是编辑器的事。
 *
 * 对外只有 window.Lint.check(text, name)：
 *   { kind, ok:true }                          —— 查过，没问题
 *   { kind, ok:false, line, col, msg, p }      —— 查到问题
 *   { kind:'' }                                —— 这类文件查不了（不显示徽标）
 *
 * msg 是**模板**（本身就是中文原句，带 {c} / {n} / {o} 占位），p 是占位值。
 * 英文模式只需要在 i18n-strings.js 给模板一条对照，渲染方把占位填掉即可。
 * ============================================================ */
(function () {
  'use strict';

  /** 扩展名 → 检查器。认不出就返回空串（界面不显示任何东西）。 */
  function kindOf(name) {
    var base = String(name || '').split('/').pop().toLowerCase();
    if (base === 'dockerfile' || base === 'makefile') return '';
    var ext = base.indexOf('.') >= 0 ? base.split('.').pop() : '';
    if (ext === 'json') return 'json';
    if (ext === 'json5' || ext === 'jsonc' || ext === 'jsonl' || ext === 'ndjson') return 'json5';
    if (/^(js|jsx|mjs|cjs|ts|tsx|java|kt|kts|scala|groovy|go|rs|c|h|cpp|cc|cxx|hpp|hh|cs|m|mm|swift|php|py|rb|pl|pm|r|dart|sh|bash|zsh|ksh)$/.test(ext)) return 'code';
    if (ext === 'css' || ext === 'scss' || ext === 'sass' || ext === 'less') return 'css';
    if (/^(html|htm|xml|svg|vue|plist|xaml|xsl|xslt|rss|atom|hbs|mustache)$/.test(ext)) return 'xml';
    if (ext === 'yml' || ext === 'yaml') return 'yaml';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    return '';
  }

  /* 徽标上的语言名：中文界面要出中文，所以这里给的是键，
     渲染方再过一遍 I18n（英文包里 括号/标签 有对照，其余原样） */
  var KIND_LABEL = {
    json: 'JSON', json5: 'JSON5', code: '括号配对', css: 'CSS',
    xml: '标签配对', yaml: 'YAML', markdown: 'Markdown'
  };

  /** 位置（字符下标）→ { line, col }，行列都从 1 起 */
  function posToLineCol(text, pos) {
    var line = 1, last = 0;
    for (var i = 0; i < pos && i < text.length; i++) {
      if (text.charCodeAt(i) === 10) { line++; last = i + 1; }
    }
    return { line: line, col: Math.max(1, pos - last + 1) };
  }

  function fail(kind, line, col, msg, p) {
    return { kind: kind, ok: false, line: line || 1, col: col || 1, msg: msg, p: p || null };
  }
  function pass(kind) { return { kind: kind, ok: true }; }

  /* ---------------- JSON / JSON5 ---------------- */

  /** V8 的报错里能读出位置：position N（新版还会再跟 line L column C） */
  function jsonPos(msg, text) {
    var m = /position (\d+)/.exec(msg);
    if (m) return posToLineCol(text, +m[1]);
    m = /line (\d+) column (\d+)/.exec(msg);
    if (m) return { line: +m[1], col: +m[2] };
    return { line: 1, col: 1 };
  }

  var RE_END = /Unexpected end/;
  var RE_COMMA_OBJ = /Expected ',' or '\}'/;
  var RE_COMMA_ARR = /Expected ',' or '\]'/;
  var RE_DQ_KEY = /Expected double-quoted property name/;
  var RE_KEY = /Expected property name/;
  var RE_CTRL = /Bad control character/;
  var RE_TOKEN = /Unexpected token/;

  /** pos 往前看，跳过空白后的字符；没有就返回空串 */
  function charBefore(text, pos) {
    for (var i = pos - 1; i >= 0; i--) {
      if (!/\s/.test(text.charAt(i))) return text.charAt(i);
    }
    return '';
  }

  /** 报错文本 → { msg 模板, p 占位 }；pos 未知时传 -1 */
  function jsonReason(msg, text, pos) {
    if (RE_END.test(msg)) return { msg: '内容提前结束' };
    if (RE_COMMA_OBJ.test(msg) || RE_COMMA_ARR.test(msg)) return { msg: '这里少了逗号或右括号' };
    if (RE_DQ_KEY.test(msg)) {
      /* V8 对尾逗号报的就是这句，位置正指着那个 } 或 ] */
      var prev = pos >= 0 ? charBefore(text, pos) : '';
      if (prev === ',') return { msg: 'JSON 里不能有尾逗号' };
      return { msg: '属性名要用双引号' };
    }
    if (RE_KEY.test(msg)) return { msg: '这里应该是一个属性名' };
    if (RE_CTRL.test(msg)) return { msg: '字符串里有控制字符' };
    if (RE_TOKEN.test(msg)) {
      var m = /token '(.)'/.exec(msg);
      var ch = '';
      /* 新版 V8 有时只给「Unexpected token '}'」不给位置，
         那就拿这个字符第一次出现的位置顶上，至少指个方向 */
      if (pos >= 0 && pos < text.length) ch = text.charAt(pos);
      else if (m && m[1]) {
        var at = text.indexOf(m[1]);
        if (at >= 0) { ch = m[1]; pos = at; }
      }
      return ch ? { msg: '出现了不该出现的字符 {c}', p: { c: '“' + ch + '”' }, pos: pos }
        : { msg: '出现了不该出现的字符', pos: pos };
    }
    return { msg: 'JSON 语法不成立' };
  }

  function checkJSON(text) {
    try {
      JSON.parse(text);
      return pass('json');
    } catch (e) {
      var m = String((e && e.message) || '');
      var at = /position (\d+)/.exec(m);
      var pos = at ? +at[1] : -1;
      var r = jsonReason(m, text, pos);
      /* 位置按字符下标重算行列：V8 括号里的 line/column 也够用，但下标更一致 */
      var lc = (r.pos != null && r.pos >= 0) ? posToLineCol(text, r.pos) : jsonPos(m, text);
      return fail('json', lc.line, lc.col, r.msg, r.p);
    }
  }

  /** 注释换成等长空格（保留换行，行号不变） */
  function stripComments(text) {
    var out = '', i = 0, n = text.length;
    while (i < n) {
      var c = text.charAt(i);
      if (c === '"' || c === "'") {
        var q = c;
        out += c; i++;
        while (i < n) {
          var d = text.charAt(i);
          if (d === '\\') { out += d + text.charAt(i + 1); i += 2; continue; }
          out += d; i++;
          if (d === q) break;
        }
        continue;
      }
      if (c === '/' && text.charAt(i + 1) === '/') {
        while (i < n && text.charAt(i) !== '\n') { out += ' '; i++; }
        continue;
      }
      if (c === '/' && text.charAt(i + 1) === '*') {
        out += '  '; i += 2;
        while (i < n && !(text.charAt(i) === '*' && text.charAt(i + 1) === '/')) {
          out += text.charAt(i) === '\n' ? '\n' : ' ';
          i++;
        }
        out += '  '; i += 2;
        continue;
      }
      out += c; i++;
    }
    return out;
  }

  /** JSON5 的宽松之处尽量抹平成 JSON 再 parse；抹不平就报「结构不成立」 */
  function checkJSON5(text) {
    var t = stripComments(text);
    /* 尾逗号：, 后面只剩空白再接 ] 或 } */
    t = t.replace(/,(\s*[\]}])/g, '$1');
    /* 单引号字符串 → 双引号（转义过的双引号要补回去） */
    t = t.replace(/'((?:[^'\\\n]|\\.)*)'/g, function (all, body) {
      return '"' + body.replace(/\\'/g, "'").replace(/"/g, '\\"') + '"';
    });
    /* 无引号的键 → 带引号 */
    t = t.replace(/([{,]\s*)([A-Za-z_$][\w$]*)(\s*:)/g, '$1"$2"$3');
    try {
      JSON.parse(t);
      return pass('json5');
    } catch (e) {
      var m = String((e && e.message) || '');
      var at = /position (\d+)/.exec(m);
      var pos = at ? +at[1] : -1;
      var r = jsonReason(m, t, pos);
      var lc = (r.pos != null && r.pos >= 0) ? posToLineCol(t, r.pos) : jsonPos(m, t);
      return fail('json5', lc.line, lc.col, r.msg, r.p);
    }
  }

  /* ---------------- 括号配对（js/ts/java/c…、css、python…） ---------------- */

  var CLOSE = { ')': '(', ']': '[', '}': '{' };

  function checkBrackets(text, kindName) {
    var stack = [], line = 1, i = 0, n = text.length;
    while (i < n) {
      var c = text.charAt(i);
      if (c === '\n') { line++; i++; continue; }
      if (c === '/' && text.charAt(i + 1) === '/') { while (i < n && text.charAt(i) !== '\n') i++; continue; }
      if (c === '/' && text.charAt(i + 1) === '*') {
        i += 2;
        while (i < n && !(text.charAt(i) === '*' && text.charAt(i + 1) === '/')) {
          if (text.charAt(i) === '\n') line++;
          i++;
        }
        i += 2;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        var q = c, startLine = line, closed = false;
        i++;
        while (i < n) {
          var d = text.charAt(i);
          if (d === '\\') { if (text.charAt(i + 1) === '\n') line++; i += 2; continue; }
          if (d === '\n') {
            line++;
            /* 单/双引号字符串不能跨行；模板串可以 */
            if (q !== '`') { i++; break; }
            i++; continue;
          }
          if (d === q) { i++; closed = true; break; }
          i++;
        }
        if (q !== '`' && !closed) return fail(kindName, startLine, 1, '字符串没有闭合');
        continue;
      }
      if (c === '(' || c === '[' || c === '{') { stack.push({ ch: c, line: line }); i++; continue; }
      if (c === ')' || c === ']' || c === '}') {
        var top = stack.pop();
        if (!top) return fail(kindName, line, 1, '多了一个 {c}', { c: '“' + c + '”' });
        if (top.ch !== CLOSE[c]) {
          return fail(kindName, line, 1, '{c} 对不上第 {n} 行的 {o}',
            { c: '“' + c + '”', n: top.line, o: '“' + top.ch + '”' });
        }
        i++;
        continue;
      }
      i++;
    }
    if (stack.length) {
      var s = stack[stack.length - 1];
      return fail(kindName, s.line, 1, '{c} 没有闭合', { c: '“' + s.ch + '”' });
    }
    return pass(kindName);
  }

  /* ---------------- 标签配对（html/xml） ---------------- */

  var VOID_TAG = {
    area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1,
    link: 1, meta: 1, param: 1, source: 1, track: 1, wbr: 1
  };

  function lineAt(text, idx) { return posToLineCol(text, idx).line; }

  function checkTags(text, kindName) {
    var re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\/([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
    var stack = [], m;
    while ((m = re.exec(text))) {
      if (m[1]) {
        var name = m[1].toLowerCase();
        var idx = -1;
        for (var k = stack.length - 1; k >= 0; k--) if (stack[k].name === name) { idx = k; break; }
        if (idx < 0) return fail(kindName, lineAt(text, m.index), 1, '{c} 没有对应的开始标签', { c: '</' + name + '>' });
        if (idx !== stack.length - 1) {
          return fail(kindName, lineAt(text, m.index), 1, '{c} 之前还有 {o} 没关',
            { c: '</' + name + '>', o: '<' + stack[stack.length - 1].name + '>' });
        }
        stack.pop();
      } else if (m[2]) {
        var tn = m[2].toLowerCase();
        if (m[4] === '/' || VOID_TAG[tn]) continue;
        stack.push({ name: tn, line: lineAt(text, m.index) });
      }
    }
    if (stack.length) {
      var s = stack[stack.length - 1];
      return fail(kindName, s.line, 1, '{c} 没有闭合', { c: '<' + s.name + '>' });
    }
    return pass(kindName);
  }

  /* ---------------- YAML / Markdown ---------------- */

  function checkYaml(text) {
    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i];
      if (/^\s*#/.test(ln)) continue;                   // 整行注释不管
      var indent = ln.slice(0, ln.length - ln.replace(/^\s+/, '').length);
      if (indent.indexOf('\t') >= 0) return fail('yaml', i + 1, 1, '缩进里不能用制表符');
    }
    return pass('yaml');
  }

  function checkMarkdown(text) {
    var fence = 0, openAt = 0, lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      if (!/^\s{0,3}(```|~~~)/.test(lines[i])) continue;
      fence++;
      if (fence % 2 === 1) openAt = i + 1;
    }
    if (fence % 2 === 1) return fail('markdown', openAt, 1, '代码块围栏没有闭合');
    return pass('markdown');
  }

  /* ---------------- 入口 ---------------- */

  function check(text, name) {
    var kind = kindOf(name);
    if (!kind) return { kind: '' };
    /* 大文件不查：压缩产物、长日志，扫一遍纯属浪费 */
    if (!text || text.length > 1024 * 1024) return { kind: '' };
    try {
      if (kind === 'json') return checkJSON(text);
      if (kind === 'json5') return checkJSON5(text);
      if (kind === 'xml') return checkTags(text, 'xml');
      if (kind === 'yaml') return checkYaml(text);
      if (kind === 'markdown') return checkMarkdown(text);
      return checkBrackets(text, kind);
    } catch (e) {
      return { kind: '' };
    }
  }

  window.Lint = { check: check, label: function (k) { return KIND_LABEL[k] || ''; } };
})();
