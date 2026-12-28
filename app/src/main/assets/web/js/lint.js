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
 *   sh/bash/zsh     **shell 词法预处理**后再配括号：注释、单/双引号、反引号、
 *                   heredoc 正文都先抹掉，case 分支那枚单飞的 `a)` 不算错
 *   html/xml        标签配对（跳过注释、CDATA、doctype、自闭合与空元素；
 *                   html 另跳过 script/style/textarea/title 正文 —— 那里面
 *                   `a < b`、`'<div>'` 都是文本；可省结束标签（<li> <p> <td>…）
 *                   按浏览器的隐式关闭处理，不再算「还没关」）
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
    if (/^(js|jsx|mjs|cjs|ts|tsx|java|kt|kts|scala|groovy|go|rs|c|h|cpp|cc|cxx|hpp|hh|cs|m|mm|swift|php|py|rb|pl|pm|r|dart)$/.test(ext)) return 'code';
    /* shell 不跟上面那组走：它的注释符、引号规则、case 分支都自成一套，
       用通用括号配对必然误报（见下面 checkShell 的说明） */
    if (/^(sh|bash|zsh|ksh)$/.test(ext)) return 'shell';
    if (ext === 'css' || ext === 'scss' || ext === 'sass' || ext === 'less') return 'css';
    if (/^(html|htm|xml|svg|vue|plist|xaml|xsl|xslt|rss|atom|hbs|mustache)$/.test(ext)) return 'xml';
    if (ext === 'yml' || ext === 'yaml') return 'yaml';
    if (ext === 'md' || ext === 'markdown') return 'markdown';
    return '';
  }

  /* 徽标上的语言名：中文界面要出中文，所以这里给的是键，
     渲染方再过一遍 I18n（英文包里 括号/标签 有对照，其余原样） */
  var KIND_LABEL = {
    json: 'JSON', json5: 'JSON5', jsonl: 'JSON Lines', code: window.I18n.t('括号配对'), shell: 'Shell', css: 'CSS',
    xml: window.I18n.t('标签配对'), yaml: 'YAML', markdown: 'Markdown'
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
    if (RE_END.test(msg)) return { msg: window.I18n.t('内容不完整') };
    /* 官方实现报的是「下一个 token」的位置；缺逗号时人要看的是上一行行尾 */
    if (RE_COMMA_OBJ.test(msg) || RE_COMMA_ARR.test(msg)) return { msg: window.I18n.t('少逗号'), lineEnd: true };
    if (RE_DQ_KEY.test(msg)) {
      /* V8 对尾逗号报的就是这句，位置正指着那个 } 或 ] */
      var prev = pos >= 0 ? charBefore(text, pos) : '';
      if (prev === ',') return { msg: window.I18n.t('尾逗号'), commaPos: commaBefore(text, pos) };
      return { msg: window.I18n.t('键要加引号') };
    }
    if (RE_KEY.test(msg)) return { msg: window.I18n.t('缺键名') };
    if (RE_CTRL.test(msg)) return { msg: window.I18n.t('含控制字符') };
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
        if (ci >= 0) return { msg: window.I18n.t('尾逗号'), commaPos: ci };
      }
      return ch ? { msg: window.I18n.t('异常字符 {c}'), p: { c: '“' + ch + '”' }, pos: pos }
        : { msg: window.I18n.t('异常字符'), pos: pos };
    }
    return { msg: window.I18n.t('JSON 有错') };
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
    if (/invalid end of input/.test(msg)) return { msg: window.I18n.t('内容不完整') };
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
            return { msg: window.I18n.t('引号没闭合'), at: { line: end.line, col: 1 } };
          }
          return { msg: window.I18n.t('少逗号'), at: end };
        }
        return { msg: window.I18n.t('多了换行'), at: { line: Math.max(1, line - 1), col: 1 } };
      }
      var e2 = looksLikeMissingComma(text, idx, ch);
      if (e2) return { msg: window.I18n.t('少逗号'), at: e2 };
      return { msg: window.I18n.t('异常字符 {c}'), p: { c: '“' + ch + '”' } };
    }
    if (/invalid identifier character/.test(msg)) return { msg: window.I18n.t('标识符有异常字符') };
    return { msg: window.I18n.t('JSON5 有错') };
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
        if (q !== '`' && !closed) return fail(kindName, startLine, 1, window.I18n.t('引号没闭合'));
        prev = q;
        word = '';
        continue;
      }
      if (c === '(' || c === '[' || c === '{') {
        stack.push({ ch: c, line: line }); prev = c; word = ''; i++; continue;
      }
      if (c === ')' || c === ']' || c === '}') {
        var top = stack.pop();
        if (!top) return fail(kindName, line, 1, window.I18n.t('多出 {c}'), { c: '“' + c + '”' });
        if (top.ch !== CLOSE[c]) {
          return fail(kindName, line, 1, window.I18n.t('{c} 不配对（第{n}行）'),
            { c: '“' + c + '”', n: top.line });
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
      return fail(kindName, sk.line, 1, window.I18n.t('{c} 没闭合'), { c: '“' + sk.ch + '”' });
    }
    return pass(kindName);
  }

  /* ---------------- shell（sh / bash / zsh / ksh） ----------------
   * 为什么不能跟 js 共用 checkBrackets：shell 里「括号」出现的地方太多，
   * 通用配对只会在健康脚本上喊「没闭合」——
   *   · `#` 是注释，注释里写「见 [README]」「用 (可选) 参数」都不算括号；
   *   · `case $x in a) …;;` 的分支标签天生就是一枚**单飞的 `)`**；
   *   · heredoc 正文（`<<EOF … EOF`）可以是任意文本，里面有啥都不该查；
   *   · 双引号里 `"$( … "…" … )"` 会**重开一层引号**（shell 的规矩）：
   *     `chk "x" "$(python3 -c "print(1)")"` 这种写法里，内层 " 关的是内层，
   *     逐字配对一定跑偏 —— 实测自家 set-version.sh 就被判了「多出 ]」。
   *
   * 做法：按 shell 的真词法走一个小状态机 —— 代码 / 单引号 / 双引号 / 反引号
   * 四个上下文，`$(` 从双引号里开一层代码上下文、遇到配对的 `)` 再回到双引号。
   * 注释、引号内容、heredoc 正文都不参与配括号；`case` 分支的单飞 `)` 靠
   * case/esac 计数放过。
   *
   * 取舍：`${ … }` 里的内容整段跳过（哪怕里面有引号）—— 宁可漏报一处，
   * 也别给正常脚本报错。 */
  function checkShell(text, kindName) {
    var stack = [], line = 1, i = 0, n = text.length;
    /* case 块进来时的括号栈深度：分支标签 `a)` 就出现在这个深度上，不算括号 */
    var caseStack = [];
    /* 上下文栈：code 是默认层；depth 记「进来时括号栈有多深」，
       双引号里开出的 $( ) 就靠它认出「哪个 ) 是它的」*/
    var frames = [{ t: 'code', depth: 0, line: 1 }];
    function top() { return frames[frames.length - 1]; }

    /** `#` 只有出现在词首才是注释：`a#b`、`\#` 都不是 */
    function wordStart() {
      var j = i - 1;
      while (j >= 0 && (text.charAt(j) === ' ' || text.charAt(j) === '\t')) j--;
      if (j < 0) return true;
      var c = text.charAt(j);
      return c !== '\\' && /[\s;|&(){}]/.test(c);
    }
    /** 从 `{` 跳到配对的 `}`（${ … } 整段跳过，返回 } 之后的下标） */
    function skipBrace(from) {
      var k = from, depth = 0;
      while (k < n) {
        var ch = text.charAt(k);
        if (ch === '\\') { k += 2; continue; }
        if (ch === '\n') line++;
        if (ch === '{') depth++;
        else if (ch === '}') { depth--; if (!depth) return k + 1; }
        k++;
      }
      return n;
    }

    while (i < n) {
      var c = text.charAt(i), f = top();

      if (c === '\n') { line++; i++; continue; }

      /* ---- 单引号：里面一切都是字面量（可以跨行） ---- */
      if (f.t === 'sq') {
        if (c === "'") { frames.pop(); i++; continue; }
        i++; continue;
      }
      /* ---- 反引号命令替换：整段跳过 ---- */
      if (f.t === 'bt') {
        if (c === '`') { frames.pop(); i++; continue; }
        i++; continue;
      }
      /* ---- 双引号：\ 转义；` 与 $( 会开新一层 ---- */
      if (f.t === 'dq') {
        if (c === '\\') { if (text.charAt(i + 1) === '\n') line++; i += 2; continue; }
        if (c === '"') { frames.pop(); i++; continue; }
        if (c === '`') { frames.push({ t: 'bt', depth: stack.length, line: line }); i++; continue; }
        if (c === '$' && text.charAt(i + 1) === '(') {
          frames.push({ t: 'code', depth: stack.length, close: ')', line: line });
          i += 2; continue;
        }
        if (c === '$' && text.charAt(i + 1) === '{') { i = skipBrace(i + 1); continue; }
        i++; continue;
      }

      /* ---- 代码层 ---- */
      if (c === ' ' || c === '\t' || c === '\r') { i++; continue; }
      if (c === '\\') { if (text.charAt(i + 1) === '\n') line++; i += 2; continue; }
      if (c === '#' && wordStart()) {
        while (i < n && text.charAt(i) !== '\n') i++;
        continue;
      }
      if (c === "'") { frames.push({ t: 'sq', depth: stack.length, line: line }); i++; continue; }
      if (c === '"') { frames.push({ t: 'dq', depth: stack.length, line: line }); i++; continue; }
      if (c === '`') { frames.push({ t: 'bt', depth: stack.length, line: line }); i++; continue; }
      if (c === '$' && text.charAt(i + 1) === '{') { i = skipBrace(i + 1); continue; }
      /* `$(` 不必特判：$ 走普通字符，下一轮的 ( 照常进括号栈，`)` 自然配平 */

      /* heredoc：<<EOF / <<-'EOF' —— 正文整段跳过（可以含任意括号、引号） */
      if (c === '<' && text.charAt(i + 1) === '<') {
        if (text.charAt(i + 2) === '<') { i += 3; continue; }      // here-string <<<
        var hm = /^<<-?\s*(?:'([^']*)'|"([^"]*)"|([A-Za-z0-9_$.\-]+))/.exec(text.slice(i));
        if (!hm) { i += 2; continue; }
        var delim = hm[1] || hm[2] || hm[3];
        var nlPos = text.indexOf('\n', i);
        var body = nlPos < 0 ? null : new RegExp(
          '^[ \t]*' + delim.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '[ \t]*\r?$', 'm'
        ).exec(text.slice(nlPos + 1));
        if (!body) { i = n; break; }        // 没收尾的 heredoc：不在这儿判，免得再报一处
        var endPos = nlPos + 1 + body.index + body[0].length;
        for (var k2 = i; k2 < endPos && k2 < n; k2++) if (text.charCodeAt(k2) === 10) line++;
        i = endPos;
        continue;
      }

      /* 关键字：只认 case / esac，用来放过 case 分支的单飞 ) */
      if (/[A-Za-z_]/.test(c)) {
        var st = i;
        while (i < n && /[A-Za-z0-9_]/.test(text.charAt(i))) i++;
        var w = text.slice(st, i);
        var before = st > 0 ? text.charAt(st - 1) : '';
        var after = i < n ? text.charAt(i) : '';
        if (!/[A-Za-z0-9_$]/.test(before) && !/[A-Za-z0-9_$]/.test(after)) {
          if (w === 'case') caseStack.push(stack.length);
          else if (w === 'esac' && caseStack.length) caseStack.pop();
        }
        continue;
      }

      if (c === '(' || c === '[' || c === '{') { stack.push({ ch: c, line: line }); i++; continue; }
      if (c === ')' || c === ']' || c === '}') {
        /* 双引号里开出的 $( … )：这一枚 ) 是把上下文还回双引号，不进括号栈 */
        if (c === ')' && f.close === ')' && stack.length === f.depth) {
          frames.pop(); i++; continue;
        }
        /* case 分支的 `a)`：深度正好是 case 进来时的深度，当成标签而不是括号 */
        if (c === ')' && caseStack.length && stack.length === caseStack[caseStack.length - 1]) {
          i++; continue;
        }
        var tk = stack.pop();
        if (!tk) {
          return fail(kindName, line, 1, window.I18n.t('多出 {c}'), { c: '\u201c' + c + '\u201d' });
        }
        if (tk.ch !== CLOSE[c]) {
          return fail(kindName, line, 1, window.I18n.t('{c} 不配对（第{n}行）'),
            { c: '\u201c' + c + '\u201d', n: tk.line });
        }
        i++; continue;
      }
      i++;
    }

    /* 还挂在引号里：这是 shell 真会挂的错，报引号本身 */
    for (var fi = frames.length - 1; fi > 0; fi--) {
      if (frames[fi].t !== 'code') return fail(kindName, frames[fi].line, 1, window.I18n.t('引号没闭合'));
    }
    if (stack.length) {
      var sk = stack[stack.length - 1];
      return fail(kindName, sk.line, 1, window.I18n.t('{c} 没闭合'), { c: '\u201c' + sk.ch + '\u201d' });
    }
    return pass(kindName);
  }

  /* ---------------- 标签配对（html/xml） ---------------- */

  var VOID_TAG = {
    area: 1, base: 1, br: 1, col: 1, embed: 1, hr: 1, img: 1, input: 1,
    link: 1, meta: 1, param: 1, source: 1, track: 1, wbr: 1
  };

  function lineAt(text, idx) { return posToLineCol(text, idx).line; }

  /* html 里这些元素的结束标签可以省（<ul><li>a<li>b</ul> 是合法文档），
     浏览器遇到下一个同类/上级标签就自己关掉。严格按 XML 那套去配，
     正常页面十有八九会被判「还没关」。 */
  var OPTIONAL_END = {
    p: 1, li: 1, dt: 1, dd: 1, td: 1, th: 1, tr: 1, thead: 1, tbody: 1, tfoot: 1,
    option: 1, optgroup: 1, rt: 1, rp: 1, caption: 1, colgroup: 1
  };
  /* 开某个标签时，栈顶若是这些元素就先隐式关掉（同 OPTIONAL_END 一家人） */
  var AUTO_CLOSE = {
    li: { li: 1 }, p: { p: 1 },
    dt: { dt: 1, dd: 1 }, dd: { dt: 1, dd: 1 },
    td: { td: 1, th: 1 }, th: { td: 1, th: 1 },
    tr: { tr: 1, td: 1, th: 1 },
    thead: { tr: 1, td: 1, th: 1, tbody: 1, tfoot: 1 },
    tbody: { tr: 1, td: 1, th: 1, tbody: 1, tfoot: 1 },
    tfoot: { tr: 1, td: 1, th: 1, tbody: 1 },
    option: { option: 1 }, optgroup: { optgroup: 1 },
    rt: { rt: 1, rp: 1 }, rp: { rt: 1, rp: 1 }
  };
  /* 内容算「纯文本」的元素：里面的 `a < b`、`'<div>'` 都不是标签。
     html 规范里这一段叫 raw text / RCDATA，浏览器压根不会在这一段里认标签。 */
  var RAWTEXT = { script: 1, style: 1, textarea: 1, title: 1 };

  function checkTags(text, kindName, html) {
    var re = /<!--[\s\S]*?(?:-->|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![^>]*>|<\/([A-Za-z][\w:.-]*)\s*>|<([A-Za-z][\w:.-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>/g;
    var stack = [], m;
    while ((m = re.exec(text))) {
      if (m[1]) {
        var name = m[1].toLowerCase();
        var idx = -1;
        for (var k = stack.length - 1; k >= 0; k--) if (stack[k].name === name) { idx = k; break; }
        if (idx < 0) return fail(kindName, lineAt(text, m.index), 1, window.I18n.t('{c} 缺开始标签'), { c: '</' + name + '>' });
        /* 中间那几层如果全是「本来就可以不写结束标签」的（<li> 里套 <p>），
           就当浏览器那样隐式关掉；只有真的漏了 <div> 这种才报 */
        var bad = null;
        for (var j = stack.length - 1; j > idx; j--) {
          if (!(html && OPTIONAL_END[stack[j].name])) { bad = stack[j]; break; }
        }
        if (bad) return fail(kindName, lineAt(text, m.index), 1, window.I18n.t('{o} 还没关'),
          { o: '<' + bad.name + '>' });
        stack.length = idx;                 // idx 自身连同上面几层一起出栈
      } else if (m[2]) {
        var tn = m[2].toLowerCase();
        if (m[4] === '/' || VOID_TAG[tn]) continue;
        /* html：script / style / textarea / title 的正文是纯文本 ——
           整段跳到它的结束标签，里面的尖括号一律不认 */
        if (html && RAWTEXT[tn]) {
          var cm = new RegExp('</' + tn + '\\s*>', 'i').exec(text.slice(re.lastIndex));
          if (!cm) return fail(kindName, lineAt(text, m.index), 1, window.I18n.t('{c} 没闭合'), { c: '<' + tn + '>' });
          re.lastIndex = re.lastIndex + cm.index + cm[0].length;
          continue;
        }
        if (html) {
          var ac = AUTO_CLOSE[tn];
          if (ac) while (stack.length && ac[stack[stack.length - 1].name]) stack.pop();
        }
        stack.push({ name: tn, line: lineAt(text, m.index) });
      }
    }
    if (stack.length) {
      var s = stack[stack.length - 1];
      return fail(kindName, s.line, 1, window.I18n.t('{c} 没闭合'), { c: '<' + s.name + '>' });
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
      if (indent.indexOf('\t') >= 0) return fail('yaml', i + 1, 1, window.I18n.t('缩进用了 Tab'));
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
    if (fence % 2 === 1) return fail('markdown', openAt, 1, window.I18n.t('``` 没闭合'));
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
      /* html 家族按浏览器那套宽容规则查；xml/svg 仍走严格配对 */
      if (kind === 'xml') {
        var base = String(name || '').split('/').pop().toLowerCase();
        var hext = base.indexOf('.') >= 0 ? base.split('.').pop() : base;
        return checkTags(text, 'xml', /^(html|htm|shtml|vue|hbs|mustache)$/.test(hext));
      }
      if (kind === 'shell') return checkShell(text, 'shell');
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
