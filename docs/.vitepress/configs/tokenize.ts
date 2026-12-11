/**
 * 使用 Intl.Segmenter 对中英文混合文本分词，供 MiniSearch 建索引与前端查询共用。
 * 注意：VitePress 会通过函数源码序列化（deserializeFunctions）把该函数传给客户端，
 * 因此函数体必须完全自包含，不能引用模块顶层变量。
 */
export function tokenizeZh(text: string): string[] {
  const g = globalThis as typeof globalThis & {
    __vpZhSegmenter?: Intl.Segmenter | null;
  };
  if (g.__vpZhSegmenter === undefined) {
    g.__vpZhSegmenter =
      typeof Intl !== "undefined" && "Segmenter" in Intl
        ? new Intl.Segmenter("zh-CN", { granularity: "word" })
        : null;
  }
  const seg = g.__vpZhSegmenter;
  if (!seg) {
    return text.split(/[\s\-_]+/).filter(Boolean);
  }
  const tokens: string[] = [];
  for (const part of seg.segment(text)) {
    if (part.isWordLike) {
      tokens.push(part.segment);
    }
  }
  return tokens;
}
