import pdfParse from "pdf-parse";

export const runtime = "nodejs";

type OutlineItem = {
  title: string;
  pageIndex: number;
  source: "outline" | "heading" | "toc";
};

type Chapter = {
  id: string;
  title: string;
  startIndex: number;
  endIndex: number;
  wordCount: number;
  preview: string;
  source: "outline" | "heading" | "toc";
};

type PageSnippet = {
  pageIndex: number;
  startIndex: number;
  wordCount: number;
  preview: string;
};

type TocEntry = {
  title: string;
  pageIndex: number;
};

type PageLine = {
  text: string;
  maxHeight: number;
  y: number;
};

type SuggestedStart = {
  startIndex: number;
  title: string;
  reason: string;
};

function splitWords(text: string) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function analyzeLines(text: string) {
  const normalized = text.replace(/\r/g, "");
  const lines = normalized.split("\n").map((line) => line.trim());
  const counts = new Map<string, number>();

  for (const line of lines) {
    if (!line) {
      continue;
    }
    const key = line.toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }

  const frequentLines = new Set<string>();
  for (const [line, count] of counts.entries()) {
    if (count >= 4 && line.length <= 60) {
      frequentLines.add(line);
    }
  }

  return { frequentLines };
}

function cleanPageText(pageText: string, frequentLines: Set<string>) {
  const lines = pageText
    .replace(/\r/g, "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .filter((line) => {
      const lower = line.toLowerCase();
      if (frequentLines.has(lower)) {
        return false;
      }
      if (/^\d{1,4}$/.test(line)) {
        return false;
      }
      return true;
    });

  return lines
    .join(" ")
    .replace(/\.{4,}/g, "...")
    .replace(/-\s+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function slugify(value: string) {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, "")
    .replace(/\s+/g, "-")
    .replace(/-+/g, "-")
    .trim();
}

function isHeadingLine(line: string) {
  if (line.length < 6 || line.length > 80) {
    return false;
  }

  if (/^(chapter|section|part|unit|book|lesson)\b/i.test(line)) {
    return true;
  }

  const letters = line.replace(/[^a-zA-Z]/g, "");
  const uppercase = letters.replace(/[^A-Z]/g, "");
  if (letters.length >= 6) {
    const uppercaseRatio = uppercase.length / letters.length;
    if (uppercaseRatio >= 0.7) {
      return true;
    }
  }

  const words = line.split(/\s+/).filter(Boolean);
  if (words.length >= 2 && words.length <= 8 && line.length <= 60) {
    const titleCase = words.every((word) => /^[A-Z][a-z0-9]+$/.test(word));
    if (titleCase) {
      return true;
    }
  }

  return false;
}

function parseRomanNumeral(value: string) {
  const roman = value.toLowerCase();
  const map: Record<string, number> = {
    i: 1,
    v: 5,
    x: 10,
    l: 50,
    c: 100,
  };
  let total = 0;
  let prev = 0;
  for (let i = roman.length - 1; i >= 0; i -= 1) {
    const current = map[roman[i]] ?? 0;
    if (current < prev) {
      total -= current;
    } else {
      total += current;
      prev = current;
    }
  }
  return total > 0 ? total : null;
}

function parsePageNumber(value: string) {
  if (/^\d{1,4}$/.test(value)) {
    return Number(value);
  }
  if (/^[ivxlc]+$/i.test(value)) {
    return parseRomanNumeral(value);
  }
  return null;
}

function detectHeadingItems(pages: string[]) {
  const items: OutlineItem[] = [];

  pages.forEach((pageText, index) => {
    const lines = pageText
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    const candidates = lines.slice(0, 14);
    for (const candidate of candidates) {
      if (!isHeadingLine(candidate)) {
        continue;
      }
      items.push({ title: candidate, pageIndex: index, source: "heading" });
      break;
    }
  });

  return items;
}

function detectTocItems(pages: string[], totalPages: number) {
  const items: OutlineItem[] = [];

  pages.forEach((pageText, index) => {
    const lines = pageText
      .replace(/\r/g, "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);

    if (lines.length < 6) {
      return;
    }

    const header = lines.slice(0, 5).join(" ").toLowerCase();
    const isTocPage = header.includes("contents") || header.includes("table of contents");

    let matches = 0;
    const tocLines: OutlineItem[] = [];

    for (const line of lines) {
      const dotted = line.match(/^(.+?)\.{2,}\s*(\d{1,4}|[ivxlc]+)$/i);
      const spaced = line.match(/^(.+?)\s+(\d{1,4}|[ivxlc]+)$/i);
      const match = dotted ?? spaced;
      if (!match) {
        continue;
      }

      const title = match[1].trim();
      const pageToken = match[2].trim();
      const pageNumber = parsePageNumber(pageToken);
      if (!title || pageNumber === null) {
        continue;
      }

      if (pageNumber < 1 || pageNumber > totalPages + 5) {
        continue;
      }

      matches += 1;
      tocLines.push({
        title,
        pageIndex: Math.max(0, pageNumber - 1),
        source: "toc",
      });
    }

    if ((isTocPage && matches >= 3) || matches >= 6) {
      items.push(...tocLines);
    }
  });

  return items;
}

function detectHeadingItemsFromLines(pageLines: PageLine[][]) {
  const items: OutlineItem[] = [];

  pageLines.forEach((lines, index) => {
    if (lines.length === 0) {
      return;
    }

    const sizes = lines
      .map((line) => line.maxHeight)
      .filter((size) => size > 0)
      .sort((a, b) => a - b);
    const median = sizes.length
      ? sizes[Math.floor(sizes.length / 2)]
      : 0;
    const threshold = median * 1.2;
    const candidates = lines.slice(0, 8);

    for (const candidate of candidates) {
      if (candidate.maxHeight < threshold) {
        continue;
      }
      if (!isHeadingLine(candidate.text)) {
        continue;
      }
      items.push({ title: candidate.text, pageIndex: index, source: "heading" });
      break;
    }
  });

  return items;
}

async function resolveDestPageIndex(dest: unknown, pdf: any) {
  let resolved = dest as any;
  if (typeof resolved === "string") {
    resolved = await pdf.getDestination(resolved);
  }

  if (!Array.isArray(resolved) || resolved.length === 0) {
    return null;
  }

  const destRef = resolved[0];
  if (typeof destRef === "number") {
    return destRef;
  }

  try {
    const pageIndex = await pdf.getPageIndex(destRef);
    return pageIndex;
  } catch (error) {
    return null;
  }
}

async function flattenOutline(outline: any[] | null, pdf: any) {
  const items: OutlineItem[] = [];
  if (!outline) {
    return items;
  }

  for (const entry of outline) {
    const title = typeof entry.title === "string" ? entry.title.trim() : "";
    const pageIndex = await resolveDestPageIndex(entry.dest, pdf);
    if (title && typeof pageIndex === "number") {
      items.push({ title, pageIndex, source: "outline" });
    }

    if (entry.items && entry.items.length > 0) {
      const nested = await flattenOutline(entry.items, pdf);
      items.push(...nested);
    }
  }

  return items;
}

function buildPageLines(items: any[]) {
  const buckets: Array<{
    y: number;
    maxHeight: number;
    parts: string[];
  }> = [];

  const findBucket = (y: number) =>
    buckets.find((bucket) => Math.abs(bucket.y - y) < 2);

  for (const item of items) {
    const text = typeof item.str === "string" ? item.str.trim() : "";
    if (!text) {
      continue;
    }

    const y = item.transform ? Number(item.transform[5]) : 0;
    const height = Math.abs(
      typeof item.height === "number"
        ? item.height
        : item.transform
        ? Number(item.transform[3])
        : 0
    );

    const bucket = findBucket(y);
    if (bucket) {
      bucket.parts.push(text);
      bucket.maxHeight = Math.max(bucket.maxHeight, height);
    } else {
      buckets.push({ y, maxHeight: height, parts: [text] });
    }
  }

  const lines: PageLine[] = buckets
    .sort((a, b) => b.y - a.y)
    .map((bucket) => {
      const text = bucket.parts.join(" ").replace(/\s+/g, " ").trim();
      return { text, maxHeight: bucket.maxHeight, y: bucket.y };
    })
    .filter((line) => line.text.length > 0);

  const pageText = lines.map((line) => line.text).join("\n");

  return { lines, pageText };
}

async function extractPdfPages(data: Uint8Array) {
  const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as any;
  const loadingTask = pdfjs.getDocument({
    data,
    useWorkerFetch: false,
    isEvalSupported: false,
    disableFontFace: true,
  });

  const pdf = await loadingTask.promise;
  const pages: string[] = [];
  const pageLines: PageLine[][] = [];

  for (let pageIndex = 1; pageIndex <= pdf.numPages; pageIndex += 1) {
    const page = await pdf.getPage(pageIndex);
    const content = await page.getTextContent();
    const { lines, pageText } = buildPageLines(content.items as any[]);
    pages.push(pageText);
    pageLines.push(lines);
  }

  const outline = await pdf.getOutline();
  const outlineItems = await flattenOutline(outline, pdf);

  return { pages, pageLines, outlineItems };
}

function selectChapterItems(
  outline: OutlineItem[],
  headings: OutlineItem[],
  tocItems: OutlineItem[]
) {
  if (outline.length > 1) {
    return outline;
  }

  if (tocItems.length >= 3) {
    return tocItems;
  }

  if (headings.length > 0) {
    return headings;
  }

  return outline.length > 0 ? outline : tocItems;
}

function buildChapters(
  items: OutlineItem[],
  pageWordOffsets: number[],
  words: string[]
) {
  const chapters: Chapter[] = [];
  const totalWords = words.length;
  const seen = new Set<string>();

  for (let index = 0; index < items.length; index += 1) {
    const item = items[index];
    const startIndex = Math.min(
      pageWordOffsets[item.pageIndex] ?? 0,
      totalWords
    );
    const nextPageIndex = items[index + 1]?.pageIndex ?? pageWordOffsets.length;
    const endIndex = Math.min(
      pageWordOffsets[nextPageIndex] ?? totalWords,
      totalWords
    );
    const wordCount = Math.max(0, endIndex - startIndex);
    if (wordCount === 0) {
      continue;
    }

    const preview = words.slice(startIndex, Math.min(endIndex, startIndex + 24)).join(" ");
    const idBase = slugify(item.title) || `chapter-${item.pageIndex}`;
    const id = `${idBase}-${item.pageIndex}`;
    if (seen.has(id)) {
      continue;
    }

    seen.add(id);
    chapters.push({
      id,
      title: item.title,
      startIndex,
      endIndex,
      wordCount,
      preview,
      source: item.source,
    });
  }

  return chapters;
}

function isFrontMatterTitle(title: string) {
  const value = title.toLowerCase();
  const frontMatterMatchers = [
    /copyright/,
    /all rights reserved/,
    /table of contents/,
    /^contents$/,
    /foreword/,
    /preface/,
    /acknowledg(e)?ments/,
    /dedication/,
    /about the author/,
    /edition/,
    /legal/,
  ];

  return frontMatterMatchers.some((matcher) => matcher.test(value));
}

function findStartIndexByWords(words: string[]): SuggestedStart | null {
  for (let index = 0; index < words.length - 1; index += 1) {
    const current = words[index].toLowerCase();
    const next = words[index + 1].toLowerCase();
    const nextIsNumber = /^\d+$/.test(next);
    const nextIsRoman = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/.test(next);
    if ((current === "chapter" || current === "part") && (nextIsNumber || nextIsRoman)) {
      return {
        startIndex: index,
        title: `${current} ${words[index + 1]}`,
        reason: "Detected chapter/part marker",
      };
    }
  }

  const introIndex = words.findIndex(
    (word) => word.toLowerCase() === "introduction"
  );
  if (introIndex >= 0) {
    return {
      startIndex: introIndex,
      title: "Introduction",
      reason: "Detected introduction",
    };
  }

  return null;
}

function chooseSuggestedStart(
  chapters: Chapter[],
  words: string[]
): SuggestedStart | null {
  const sortedChapters = [...chapters].sort(
    (a, b) => a.startIndex - b.startIndex
  );

  for (const chapter of sortedChapters) {
    if (chapter.wordCount < 120) {
      continue;
    }
    if (isFrontMatterTitle(chapter.title)) {
      continue;
    }
    return {
      startIndex: chapter.startIndex,
      title: chapter.title,
      reason: "Detected primary section",
    };
  }

  return findStartIndexByWords(words);
}

export async function POST(request: Request) {
  try {
    const formData = await request.formData();
    const file = formData.get("file");

    if (!file || !(file instanceof File)) {
      return Response.json({ error: "No PDF uploaded." }, { status: 400 });
    }

    const arrayBuffer = await file.arrayBuffer();
    const buffer = Buffer.from(arrayBuffer);

    try {
      const { pages, pageLines, outlineItems } = await extractPdfPages(
        new Uint8Array(arrayBuffer)
      );
      console.log(`PDF parsed successfully: ${pages.length} pages`);
      const rawText = pages.join("\n");
      const { frequentLines } = analyzeLines(rawText);
      const cleanedPages = pages.map((page) =>
        cleanPageText(page, frequentLines)
      );
      const cleanedText = cleanedPages.join(" ").replace(/\s+/g, " ").trim();
      const words = splitWords(cleanedText);
      const pageWordOffsets: number[] = [0];

      for (const page of cleanedPages) {
        const count = splitWords(page).length;
        pageWordOffsets.push(pageWordOffsets[pageWordOffsets.length - 1] + count);
      }

      const headingItems = pageLines.length
        ? detectHeadingItemsFromLines(pageLines)
        : detectHeadingItems(pages);
      const tocItems = detectTocItems(pages, cleanedPages.length);
      const chapterItems = selectChapterItems(outlineItems, headingItems, tocItems);
      const chapters = buildChapters(chapterItems, pageWordOffsets, words);
      const tocEntries: TocEntry[] = tocItems.map((item) => ({
        title: item.title,
        pageIndex: item.pageIndex,
      }));
      const pageSnippets: PageSnippet[] = cleanedPages.map((page, index) => {
        const pageWords = splitWords(page);
        return {
          pageIndex: index,
          startIndex: pageWordOffsets[index] ?? 0,
          wordCount: pageWords.length,
          preview: pageWords.slice(0, 80).join(" "),
        };
      });
      const warning =
        words.length < 40
          ? "This PDF appears to have very little extractable text. It may be scanned or image-only."
          : null;
      const suggestedStart = chooseSuggestedStart(chapters, words);

      return Response.json({
        text: cleanedText,
        chapters,
        pageCount: cleanedPages.length,
        pageSnippets,
        tocEntries,
        wordCount: words.length,
        suggestedStart,
        warning,
      });
    } catch (pdfjsError) {
      console.error("pdfjs failed, using fallback parser:", pdfjsError);
      const parsed = await pdfParse(buffer);
      const fallbackText = parsed.text ?? "";
      const { frequentLines } = analyzeLines(fallbackText);
      const cleanedText = cleanPageText(fallbackText, frequentLines);
      const words = splitWords(cleanedText);
      const pageSnippets: PageSnippet[] = [
        {
          pageIndex: 0,
          startIndex: 0,
          wordCount: words.length,
          preview: words.slice(0, 80).join(" "),
        },
      ];
      const warning =
        "Chapter detection unavailable for this file. Using basic text extraction.";
      const suggestedStart = findStartIndexByWords(words);

      return Response.json({
        text: cleanedText,
        chapters: [],
        pageCount: 1,
        pageSnippets,
        tocEntries: [],
        wordCount: words.length,
        suggestedStart,
        warning,
      });
    }
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error";
    console.error("PDF parse error", error);
    return Response.json(
      { error: "Failed to parse PDF.", details: message },
      { status: 500 }
    );
  }
}
