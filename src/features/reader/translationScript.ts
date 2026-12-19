const MAX_TEXT_NODES = 500;
const MAX_CHARACTERS = 20_000;

const COLLECT_TEXT_NODES = `
function collectTextNodes() {
  var skippedParent = /^(script|style|noscript)$/;
  var letter = /\\p{L}/u;
  var entries = [];
  var characters = 0;
  var walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  for (var node = walker.nextNode(); node && entries.length < ${MAX_TEXT_NODES}; node = walker.nextNode()) {
    var text = node.nodeValue.trim();
    if (skippedParent.test(node.parentNode.localName) || !letter.test(text)) continue;
    characters += text.length;
    if (characters > ${MAX_CHARACTERS}) break;
    entries.push({ node: node, original: node.nodeValue });
  }
  document.textNodesForTranslation = entries;
  return entries;
}
`;

export const collectTextNodesScript = (messagePrefix: string) => `
(function () {
  ${COLLECT_TEXT_NODES}
  var texts = collectTextNodes().map(function (entry) { return entry.original.trim(); });
  window.ReactNativeWebView.postMessage(${JSON.stringify(messagePrefix)} + JSON.stringify(texts));
})();
true;
`;

export const applyTranslationsScript = (texts: string[]) => `
(function (translations) {
  ${COLLECT_TEXT_NODES}
  var entries = document.textNodesForTranslation || collectTextNodes();
  entries.forEach(function (entry, index) {
    var translation = (translations[index] || '').trim();
    if (!translation) return;
    var original = entry.original;
    var leading = original.slice(0, original.length - original.trimStart().length);
    var trailing = original.slice(original.trimEnd().length);
    entry.node.nodeValue = leading + translation + trailing;
  });
})(${JSON.stringify(texts)});
true;
`;

export const restoreOriginalScript = () => `
(document.textNodesForTranslation || []).forEach(function (entry) {
  entry.node.nodeValue = entry.original;
});
true;
`;

export function parseCollectedTexts(json: string): string[] {
  try {
    const parsed: unknown = JSON.parse(json);
    return Array.isArray(parsed) && parsed.every((text) => typeof text === 'string') ? parsed : [];
  } catch {
    return [];
  }
}
