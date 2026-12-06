(function () {
  const delimiters = new RegExp([
    String.raw`(?<!\\)\$\$(?<dollarBlock>[\s\S]+?)(?<!\\)\$\$`,
    String.raw`(?<!\\)\\\[(?<bracketBlock>[\s\S]+?)\\\]`,
    String.raw`(?<!\\)\\\((?<parenInline>[^\n]+?)\\\)`,
    // A closing dollar before a letter or digit is usually the next price or expression.
    String.raw`(?<![\\$])\$(?![\s$])(?<dollarInline>(?:\\.|[^\\$\n])+?)(?<!\s)\$(?![$\p{L}\p{N}])`
  ].join('|'), 'gu');

  function renderTextMath(node, katex) {
    const text = node.data;
    const result = document.createDocumentFragment();
    let offset = 0;
    for (const match of text.matchAll(delimiters)) {
      const { dollarBlock, bracketBlock, parenInline, dollarInline } = match.groups;
      const display = dollarBlock ?? bracketBlock;
      const math = (display ?? parenInline ?? dollarInline).trim();
      if (!math) continue;

      const formula = document.createElement('span');
      try {
        katex.render(math, formula, { displayMode: display !== undefined, trust: false, maxExpand: 200, maxSize: 40 });
      } catch (error) {
        if (!(error instanceof katex.ParseError)) throw error;
        continue;
      }
      result.append(text.slice(offset, match.index), formula);
      offset = match.index + match[0].length;
    }
    if (offset > 0) {
      result.append(text.slice(offset));
      node.replaceWith(result);
    }
  }

  window.renderReplyMath = function (reply) {
    if (!window.katex) return;
    const walker = document.createTreeWalker(reply, NodeFilter.SHOW_TEXT);
    const nodes = [];
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement.closest('pre, code')) nodes.push(node);
    }
    for (const node of nodes) renderTextMath(node, window.katex);
  };
})();
