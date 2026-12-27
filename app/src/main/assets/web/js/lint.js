/* ============================================================
 * lint.js — 文件页的「顺手查一下」
 *
 * 打开一个仓库文件，除了上色，还想知道「这段内容本身立不立得住」：
 * 改坏的 package.json、漏了右括号的 js、没闭合的标签。
 *
 * ══ 各语言用什么查 ══
 *   json            **原生 JSON.parse 判对错**（标准就是它）；位置优先取 V8 报错里的
 *                   position，V8 不报位置那几类（`Unexpected token '}'`）再交给下面的
 *                   小扫描器定位 —— 扫描器只定位置，不判对错
 *   json5/jsonc     **官方 json5 库**（vendor/json5.min.js，v2.2.3，MIT）：它报
 *                   「invalid character 'x' at 行:列」，行号直接就是原文行号
 *   jsonl/ndjson    逐行当严格 JSON 查，行号换算成文件里的真实行号
 *   js/ts/java/c…   括号配对（跳过字符串、注释、模板串）
 *   html/xml        标签配对（跳过注释、CDATA、doctype、自闭合与空元素）
 *   yaml            缩进里不许出现制表符
 *   markdown        代码围栏 ``` 是否成对
 *   css/scss        括号配对（@media 这类块同样按括号算）
 *
 * ══ 行号一定要对 ══
 * 解析器报的是「它卡住的那个 token」：少逗号卡在下一行的第一个字，字符串没闭合
 * 卡在下一行行首。人要看的是**该改的那一行**，所以这两类位置统一往回挪到
 * 上一行行尾 / 字符串所在行；尾逗号则直接指向那个多余的逗号。
 * 以前那条「把 JSON5 抹平成 JSON 再 parse」的兜底已删除：改文本长度必然错位，
 * 与其给错行号，不如没有官方库时不出徽标。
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
    if (ext === 'json5' || ext === 'jsonc') return 'json5';
    if (ext === 'jsonl' || ext === 'ndjson') return 'jsonl';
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
    json: 'JSON', json5: 'JSON5', jsonl: 'JSON Lines', code: '括号配对', css: 'CSS',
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

  /** 原生 JSON.parse 判对错，但 V8 有一类报错（`Unexpected token '}'`）不带位置。
      这里补一个小扫描器，只在需要位置时跑：它**不参与判对错**，标准始终以原生
      实现为准，做错的只是「把光标指到哪儿」。返回 -1 表示没找出来。 */
  function jsonErrIndex(text) {
    var i = 0, n = text.length;
    function ws() {
      while (i < n) {
        var c = text.charAt(i);
        if (c === ' ' || c === '\n' || c === '\r' || c === '\t') i++; else break;
      }
    }
    function bad() { throw { at: i }; }
    function str() {
      i++;                                        // 开引号
      while (i < n) {
        var c = text.charAt(i);
        if (c === '\\') { i += 2; continue; }
        if (c === '"') { i++; return; }
        i++;
      }
      bad();                                      // 字符串没闭合
    }
    function obj() {
      i++; ws();
      if (text.charAt(i) === '}') { i++; return; }
      for (;;) {
        ws();
        if (text.charAt(i) !== '"') bad();        // 键必须是双引号串
        str(); ws();
        if (text.charAt(i) !== ':') bad();
        i++;
        value(); ws();
        var c = text.charAt(i);
        if (c === ',') { i++; continue; }
        if (c === '}') { i++; return; }
        bad();
      }
    }
    function arr() {
      i++; ws();
      if (text.charAt(i) === ']') { i++; return; }
      for (;;) {
        value(); ws();
        var c = text.charAt(i);
        if (c === ',') { i++; continue; }
        if (c === ']') { i++; return; }
        bad();
      }
    }
    function value() {
      ws();
      if (i >= n) bad();
      var c = text.charAt(i);
      if (c === '{') { obj(); return; }
      if (c === '[') { arr(); return; }
      if (c === '"') { str(); return; }
      if (c === 't' && text.substr(i, 4) === 'true') { i += 4; return; }
      if (c === 'f' && text.substr(i, 5) === 'false') { i += 5; return; }
      if (c === 'n' && text.substr(i, 4) === 'null') { i += 4; return; }
      var m = /^-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?/.exec(text.slice(i, i + 400));
      if (m && m[0].length) { i += m[0].length; return; }
      bad();
    }
    try {
      value(); ws();
      if (i < n) bad();                           // 值后面还有东西
      return -1;
    } catch (e) {
      return (e && typeof e.at === 'number') ? e.at : -1;
    }
  }

  /** pos 往前跳过空白，若是逗号就返回它的下标，否则 -1（尾逗号定位用） */
  function commaBefore(text, pos) {
    for (var i = pos - 1; i >= 0; i--) {
      var c = text.charAt(i);
      if (c === ' ' || c === '\t' || c === '\n' || c === '\r') continue;
      return c === ',' ? i : -1;
    }
    return -1;
  }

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
    /* 官方实现报的是「下一个 token」的位置；缺逗号时人要看的是上一行行尾 */
    if (RE_COMMA_OBJ.test(msg) || RE_COMMA_ARR.test(msg)) return { msg: '这里少了逗号或右括号', lineEnd: true };
    if (RE_DQ_KEY.test(msg)) {
      /* V8 对尾逗号报的就是这句，位置正指着那个 } 或 ] */
      var prev = pos >= 0 ? charBefore(text, pos) : '';
      if (prev === ',') return { msg: 'JSON 里不能有尾逗号', commaPos: commaBefore(text, pos) };
      return { msg: '属性名要用双引号' };
    }
    if (RE_KEY.test(msg)) return { msg: '这里应该是一个属性名' };
    if (RE_CTRL.test(msg)) return { msg: '字符串里有控制字符' };
    if (RE_TOKEN.test(msg)) {
      var m = /token '(.)'/.exec(msg);
      var ch = '';
      /* V8 对「Unexpected token '}'」不给位置。以前拿这个字符第一次出现的位置
         顶上 —— `{"a":{"b":}}` 会指到第 7 列而不是真正的第 11 列。现在交给
         扫描器按结构找，找不到才退回到「第一次出现」这种粗办法。 */
      if (pos >= 0 && pos < text.length) ch = text.charAt(pos);
      if (pos < 0) {
        var idx = jsonErrIndex(text);
        if (idx >= 0 && idx < text.length) { ch = text.charAt(idx); pos = idx; }
        else if (m && m[1] && text.indexOf(m[1]) >= 0) { ch = m[1]; pos = text.indexOf(m[1]); }
      }
      /* `[1, 2,]` 这种尾逗号：位置指着 ] 或 }，改成指着那个多余的逗号 */
      if ((ch === ']' || ch === '}') && pos >= 0) {
        var ci = commaBefore(text, pos);
        if (ci >= 0) return { msg: 'JSON 里不能有尾逗号', commaPos: ci };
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
      if (r.commaPos != null && r.commaPos >= 0) {
        var cp = posToLineCol(text, r.commaPos);
        return fail('json', cp.line, cp.col, r.msg, r.p);
      }
      if (r.lineEnd && pos >= 0) {
        var end = prevLineEnd(text, pos);
        if (end) return fail('json', end.line, end.col, r.msg, r.p);
      }
      /* 位置按字符下标重算行列：V8 括号里的 line/column 也够用，但下标更一致 */
      var lc = (r.pos != null && r.pos >= 0) ? posToLineCol(text, r.pos) : jsonPos(m, text);
      return fail('json', lc.line, lc.col, r.msg, r.p);
    }
  }

  /** 「行:列」→ 字符下标；列是 1 起的，官方库偶尔给 0（行首之前） */
  function indexOfLineCol(text, line, col) {
    var n = 1, i = 0;
    while (i < text.length && n < line) {
      if (text.charAt(i) === '\n') n++;
      i++;
    }
    return Math.min(text.length, i + Math.max(0, col - 1));
  }

  /** 官方库把出错字符写进报错里，可能带转义：倒引号里是 `\"` `\n` 这种 */
  function json5Char(raw) {
    return String(raw).replace(/\\n/g, '\n').replace(/\\t/g, '\t').replace(/\\r/g, '\r')
      .replace(/\\(.)/g, '$1');
  }

  /** 上一行最后一个非空白字符之后的那个位置 —— 缺逗号时人要看的是行尾，
      而不是下一行的第一个字（官方解析器报的总是「下一个 token」）。
      中间没有换行就不算：`0x1G` 这种同行的意外字符不该被当成缺逗号。 */
  function prevLineEnd(text, idx) {
    var i = idx - 1, sawNewline = false;
    while (i >= 0) {
      var c = text.charAt(i);
      if (c === '\n' || c === '\r') { sawNewline = true; i--; continue; }
      if (c === ' ' || c === '\t') { i--; continue; }
      break;
    }
    if (i < 0) return null;
    var p = posToLineCol(text, i);
    return { line: p.line, col: p.col + 1, at: i, sawNewline: sawNewline };
  }

  /** 出错的字符像是「本该在这里有逗号」吗：跨行，且上一行停在值的结尾 */
  function looksLikeMissingComma(text, idx, ch) {
    if (!/[\"'{\[A-Za-z0-9_$@]/.test(ch)) return null;
    var end = prevLineEnd(text, idx);
    if (!end || !end.sawNewline) return null;
    return /[\"'\]\}0-9A-Za-z]/.test(text.charAt(end.at)) ? end : null;
  }

  /** 官方 JSON5 的报错固定是「JSON5: <原因> at 行:列」，位置指原文，行号直接可用。
      唯一要修的是两类「位置指着下一个 token」的情况：字符串忘了收尾、
      少了逗号 —— 人要看的是出问题那一行的行尾，不是下一行的开头。 */
  function json5Reason(msg, text, idx, line) {
    if (/invalid end of input/.test(msg)) return { msg: '内容提前结束' };
    var m = /invalid character '((?:\\.|[^'])*)'/.exec(msg);
    if (m) {
      var ch = json5Char(m[1]);
      if (ch === '\n' || ch === '\r') {
        /* 官方库把「字符串里出现换行」报成 invalid character '\n'，位置在换行之后。
           这一行引号是奇数个 → 字符串忘了收尾；否则是值写完了却没逗号。 */
        var end = prevLineEnd(text, idx);
        if (end) {
          var from = text.lastIndexOf('\n', end.at) + 1;
          var seg = text.slice(from, end.at + 1);
          if (((seg.match(/["']/g) || []).length) % 2 === 1) {
            return { msg: '字符串没有闭合', at: { line: end.line, col: 1 } };
          }
          return { msg: '这里少了逗号', at: end };
        }
        return { msg: '这里出现了换行', at: { line: Math.max(1, line - 1), col: 1 } };
      }
      var e2 = looksLikeMissingComma(text, idx, ch);
      if (e2) return { msg: '这里少了逗号', at: e2 };
      return { msg: '出现了不该出现的字符 {c}', p: { c: '“' + ch + '”' } };
    }
    if (/invalid identifier character/.test(msg)) return { msg: '标识符里有不该出现的字符' };
    return { msg: 'JSON5 语法不成立' };
  }

  function checkJSON5(text) {
    var J = window.JSON5 || (typeof JSON5 !== 'undefined' ? JSON5 : null);
    /* 没有官方库就不出徽标：以前那条「抹平成 JSON 再 parse」的兜底会给出
       错位的行号（删逗号、加引号都在改文本长度），宁可什么都不说。 */
    if (!J || typeof J.parse !== 'function') return { kind: '' };
    try {
      J.parse(text);
      return pass('json5');
    } catch (e) {
      var msg = String((e && e.message) || '');
      var at = /at (\d+):(\d+)\s*$/.exec(msg);
      var line = at ? +at[1] : 1, col = at ? +at[2] : 1;
      var idx = indexOfLineCol(text, line, col || 1);
      var r = json5Reason(msg, text, idx, line);
      if (r.at) return fail('json5', r.at.line, r.at.col, r.msg, r.p);
      return fail('json5', line, col || 1, r.msg, r.p);
    }
  }

  /** JSON Lines：每行必须是一个完整 JSON。行号是文件里的真实行号 */
  function checkJsonl(text) {
    var lines = text.split('\n');
    for (var i = 0; i < lines.length; i++) {
      var ln = lines[i].replace(/\r$/, '');
      if (!ln.trim()) continue;
      try {
        JSON.parse(ln);
      } catch (e) {
        var m = String((e && e.message) || '');
        var at = /position (\d+)/.exec(m);
        var pos = at ? +at[1] : -1;
        var r = jsonReason(m, ln, pos);
        var col = (r.pos != null && r.pos >= 0) ? r.pos + 1 : 1;
        return fail('jsonl', i + 1, col, r.msg, r.p);
      }
    }
    return pass('jsonl');
  }

  /* ---------------- 括号配对（js/ts/java/c…、css、python…） ---------------- */

  var CLOSE = { ')': '(', ']': '[', '}': '{' };

  /* 正则字面量里出现 ( [ { ' 是家常便饭：`/:\/\//`、`/(?:a|b)/`、`/[{}]/`。
     不把它当整体跳过，光凭括号数就会给健康文件报「对不上」——实测自家 17 个
     js 全被冤枉。这里按「上一个有效记号」判断 `/` 是正则还是除号：
     表达式开头的位置（含 return / typeof 这类关键字之后）才算正则。 */
  var REGEX_AFTER_WORD = {
    return: 1, typeof: 1, instanceof: 1, in: 1, of: 1, new: 1, delete: 1,
    void: 1, throw: 1, case: 1, do: 1, else: 1, yield: 1, await: 1
  };

  function checkBrackets(text, kindName) {
    var stack = [], line = 1, i = 0, n = text.length;
    var prev = '';          // 上一个有效字符（跳过空白后）
    var word = '';          // 正在读的标识符
    var lastWord = '';      // 上一个标识符，用来认 return / typeof
    var js = kindName === 'code';

    /* `/` 前面这些东西，说明接下来是一个值，所以是正则而不是除号 */
    function regexAllowed() {
      if (!prev) return true;
      if (/[([{,;:=!&|?+\-*%<>~^]/.test(prev)) return true;
      return !!(lastWord && REGEX_AFTER_WORD[lastWord]);
    }

    while (i < n) {
      var c = text.charAt(i);
      if (c === '\n') { line++; if (word) { lastWord = word; word = ''; } i++; continue; }
      /* 空白把上一个标识符收尾：`return /re/` 靠它认成正则而不是除号 */
      if (c === ' ' || c === '\t' || c === '\r') { if (word) { lastWord = word; word = ''; } i++; continue; }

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
      /* js 的除法与正则长得一样，靠前一个记号区分；其它语言（css 等）没有正则 */
      if (js && c === '/' && regexAllowed()) {
        var startLine2 = line, inClass = false, ok = false;
        i++;
        while (i < n) {
          var d = text.charAt(i);
          if (d === '\\') { if (text.charAt(i + 1) === '\n') line++; i += 2; continue; }
          if (d === '[') { inClass = true; i++; continue; }
          if (d === ']') { inClass = false; i++; continue; }
          if (d === '\n') break;                       // 断了：其实不是正则
          if (d === '/' && !inClass) { i++; ok = true; break; }
          i++;
        }
        if (ok) {
          while (i < n && /[a-z]/i.test(text.charAt(i))) i++;   // 标志位 gimsuy
          prev = '/';
          word = '';
          continue;
        }
        /* 没闭合就当除号：回到斜杠之后继续按普通字符走 */
        if (line !== startLine2) line = startLine2;
        prev = '/';
        word = '';
        i++;
        continue;
      }
      if (c === '"' || c === "'" || c === '`') {
        var q = c, startLine = line, closed = false;
        i++;
        while (i < n) {
          var d2 = text.charAt(i);
          if (d2 === '\\') { if (text.charAt(i + 1) === '\n') line++; i += 2; continue; }
          if (d2 === '\n') {
            line++;
            /* 单/双引号字符串不能跨行；模板串可以 */
            if (q !== '`') { i++; break; }
            i++; continue;
          }
          if (d2 === q) { i++; closed = true; break; }
          i++;
        }
        /* 字符串没闭合只在「真的到文件末尾或行尾就断了」时才报；
           js 里还有一处例外：`'` 出现在正则里（上面已跳过），不会走到这 */
        if (q !== '`' && !closed) return fail(kindName, startLine, 1, '字符串没有闭合');
        prev = q;
        word = '';
        continue;
      }
      if (c === '(' || c === '[' || c === '{') {
        stack.push({ ch: c, line: line }); prev = c; word = ''; i++; continue;
      }
      if (c === ')' || c === ']' || c === '}') {
        var top = stack.pop();
        if (!top) return fail(kindName, line, 1, '多了一个 {c}', { c: '“' + c + '”' });
        if (top.ch !== CLOSE[c]) {
          return fail(kindName, line, 1, '{c} 对不上第 {n} 行的 {o}',
            { c: '“' + c + '”', n: top.line, o: '“' + top.ch + '”' });
        }
        prev = c; word = ''; i++;
        continue;
      }
      if (/[A-Za-z0-9_$@#]/.test(c)) {
        word += c;
      } else {
        if (word) { lastWord = word; word = ''; }
      }
      prev = c;
      i++;
    }
    if (stack.length) {
      var sk = stack[stack.length - 1];
      return fail(kindName, sk.line, 1, '{c} 没有闭合', { c: '“' + sk.ch + '”' });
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

  /** 压缩产物（一行几万字）不查：那是一个表达式拼成的长行，正则/除号分不清，
      查了只会给健康文件报错。人工写的源码几乎不会有一行过千字。 */
  function tooDense(text) {
    var start = 0, n = text.length;
    while (start < n) {
      var nl = text.indexOf('\n', start);
      if (nl < 0) nl = n;
      if (nl - start > 1000) return true;
      start = nl + 1;
    }
    return false;
  }

  function check(text, name) {
    var kind = kindOf(name);
    if (!kind) return { kind: '' };
    /* 大文件不查：压缩产物、长日志，扫一遍纯属浪费 */
    if (!text || text.length > 1024 * 1024) return { kind: '' };
    try {
      if (kind === 'json') return checkJSON(text);
      if (kind === 'json5') return checkJSON5(text);
      if (kind === 'jsonl') return checkJsonl(text);
      if (kind === 'xml') return checkTags(text, 'xml');
      if (kind === 'yaml') return checkYaml(text);
      if (kind === 'markdown') return checkMarkdown(text);
      if (kind === 'code' && tooDense(text)) return { kind: '' };
      return checkBrackets(text, kind);
    } catch (e) {
      return { kind: '' };
    }
  }

  window.Lint = { check: check, label: function (k) { return KIND_LABEL[k] || ''; } };
})();
