"use client";

import { type CSSProperties, useEffect, useMemo, useRef, useState } from "react";

const DEFAULT_TEXT =
  "Upload a PDF to begin. Your words will appear here, one at a time, with a focus highlight to keep your eyes centered.";

type Chapter = {
  id: string;
  title: string;
  startIndex: number;
  endIndex: number;
  wordCount: number;
  preview: string;
  source?: "outline" | "heading" | "toc";
};

type SuggestedStart = {
  startIndex: number;
  title: string;
  reason: string;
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

type RecentDoc = {
  id: string;
  name: string;
  lastOpened: string;
  progress: number;
};

function splitWords(text: string) {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(" ")
    .filter(Boolean);
}

function getDelayMs(
  word: string,
  baseMs: number,
  smartPacing: boolean
) {
  if (!smartPacing) {
    return baseMs;
  }

  let multiplier = 1;
  if (/[.!?]["')\]]?$/.test(word)) {
    multiplier += 0.6;
  } else if (/[,:;]["')\]]?$/.test(word)) {
    multiplier += 0.35;
  }

  if (/["']$/.test(word)) {
    multiplier += 0.15;
  }

  if (word.length >= 13) {
    multiplier += 0.35;
  } else if (word.length >= 9) {
    multiplier += 0.25;
  }

  return Math.round(baseMs * multiplier);
}

function getBaseMs(wpm: number, index: number, rampWords: number) {
  if (rampWords <= 0) {
    return Math.round(60000 / wpm);
  }

  const rampProgress = Math.min(1, (index + 1) / rampWords);
  const rampFactor = 0.7 + rampProgress * 0.3;
  const rampedWpm = wpm * rampFactor;
  return Math.round(60000 / rampedWpm);
}

function getDocId(file: File) {
  return `${file.name}-${file.size}-${file.lastModified}`;
}

function FocusWord({
  word,
  enabled,
  maxLength,
}: {
  word: string;
  enabled: boolean;
  maxLength: number;
}) {
  if (!word) {
    return <span className="text-zinc-400">Waiting for text...</span>;
  }

  if (!enabled) {
    return <span>{word}</span>;
  }

  const focusIndex = Math.floor(word.length / 2);
  const head = word.slice(0, focusIndex);
  const focus = word.charAt(focusIndex);
  const tail = word.slice(focusIndex + 1);
  const maxPivot = Math.floor(Math.max(maxLength, 1) / 2);
  const tailWidth = Math.max(0, Math.max(maxLength, 1) - maxPivot - 1);
  const safeScale = Math.min(
    1,
    Math.max(0.65, 18 / Math.max(word.length, 1))
  );

  return (
    <span
      className="inline-grid items-center"
      style={{
        gridTemplateColumns: `${maxPivot}ch auto ${tailWidth}ch`,
        transform: `scale(${safeScale})`,
        transformOrigin: "center",
      }}
    >
      <span className="pr-1 text-right">{head}</span>
      <span className="text-[color:var(--accent)]">{focus}</span>
      <span className="pl-1 text-left">{tail}</span>
    </span>
  );
}

function isTypingTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) {
    return false;
  }

  const tag = target.tagName.toLowerCase();
  return (
    tag === "input" ||
    tag === "textarea" ||
    target.isContentEditable
  );
}

export default function Home() {
  const [rawText, setRawText] = useState(DEFAULT_TEXT);
  const [fullText, setFullText] = useState(DEFAULT_TEXT);
  const [docId, setDocId] = useState<string | null>(null);
  const [docName, setDocName] = useState("");
  const [currentIndex, setCurrentIndex] = useState(0);
  const [isPlaying, setIsPlaying] = useState(false);
  const [wpm, setWpm] = useState(360);
  const [rampWords, setRampWords] = useState(20);
  const [smartPacing, setSmartPacing] = useState(true);
  const [focusEnabled, setFocusEnabled] = useState(true);
  const [fontSize, setFontSize] = useState(56);
  const [bgColor, setBgColor] = useState("#f8f4ec");
  const [pageBgColor, setPageBgColor] = useState("#f5f3ee");
  const [textColor, setTextColor] = useState("#111827");
  const [accentColor, setAccentColor] = useState("#e4572e");
  const [status, setStatus] = useState("");
  const [warning, setWarning] = useState<string | null>(null);
  const [chapters, setChapters] = useState<Chapter[]>([]);
  const [activeChapterId, setActiveChapterId] = useState("all");
  const [controlsOpen, setControlsOpen] = useState(false);
  const [autoSkipFrontMatter, setAutoSkipFrontMatter] = useState(true);
  const [suggestedStart, setSuggestedStart] = useState<SuggestedStart | null>(null);
  const [skippedToSuggested, setSkippedToSuggested] = useState(false);
  const [pageSnippets, setPageSnippets] = useState<PageSnippet[]>([]);
  const [tocEntries, setTocEntries] = useState<TocEntry[]>([]);
  const [selectedPage, setSelectedPage] = useState(0);
  const [manualStartPercent, setManualStartPercent] = useState(0);
  const [pageThumbnailUrl, setPageThumbnailUrl] = useState<string | null>(null);
  const [thumbnailStatus, setThumbnailStatus] = useState<
    "idle" | "loading" | "error"
  >("idle");
  const [thumbnailMap, setThumbnailMap] = useState<Record<number, string>>({});
  const [thumbnailPageCount, setThumbnailPageCount] = useState(9);
  const [recentDocs, setRecentDocs] = useState<RecentDoc[]>([]);
  const [pastedText, setPastedText] = useState("");
  const [showOnboarding, setShowOnboarding] = useState(false);
  const [pageBrowserOpen, setPageBrowserOpen] = useState(false);
  const [previewPage, setPreviewPage] = useState<number | null>(null);
  const [pdfPageCount, setPdfPageCount] = useState(0);

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const pdfDocRef = useRef<any>(null);

  const words = useMemo(() => splitWords(rawText), [rawText]);
  const fullWords = useMemo(() => splitWords(fullText), [fullText]);
  const maxWordLength = useMemo(
    () => words.reduce((max, word) => Math.max(max, word.length), 0),
    [words]
  );
  const currentWord = words[currentIndex] ?? "";
  const progress = words.length ? (currentIndex + 1) / words.length : 0;
  const baseMsPerWord = Math.round(60000 / wpm);
  const progressKey = docId ? `${docId}:${activeChapterId}` : null;
  const allPreview = fullWords.slice(0, 24).join(" ");
  const tocChapters = chapters.filter((chapter) => chapter.source === "toc");
  const selectedSnippet = pageSnippets[selectedPage] ?? null;
  const selectedThumbnail = thumbnailMap[selectedPage] ?? pageThumbnailUrl;
  const selectedPageNumber = Math.min(
    Math.max(pageSnippets.length, 1),
    selectedPage + 1
  );
  const manualStartIndex = Math.min(
    fullWords.length,
    Math.round((manualStartPercent / 100) * Math.max(fullWords.length - 1, 0))
  );
  const manualPreview = fullWords
    .slice(manualStartIndex, manualStartIndex + 40)
    .join(" ");

  useEffect(() => {
    const saved = window.localStorage.getItem("velocityReader.settings");
    if (!saved) {
      return;
    }

    try {
      const settings = JSON.parse(saved) as {
        wpm?: number;
        rampWords?: number;
        smartPacing?: boolean;
        focusEnabled?: boolean;
        fontSize?: number;
        bgColor?: string;
        pageBgColor?: string;
        textColor?: string;
        accentColor?: string;
        autoSkipFrontMatter?: boolean;
      };

      if (settings.wpm) {
        setWpm(settings.wpm);
      }
      if (settings.rampWords !== undefined) {
        setRampWords(settings.rampWords);
      }
      if (settings.smartPacing !== undefined) {
        setSmartPacing(settings.smartPacing);
      }
      if (settings.focusEnabled !== undefined) {
        setFocusEnabled(settings.focusEnabled);
      }
      if (settings.fontSize) {
        setFontSize(settings.fontSize);
      }
      if (settings.bgColor) {
        setBgColor(settings.bgColor);
      }
      if (settings.pageBgColor) {
        setPageBgColor(settings.pageBgColor);
      }
      if (settings.textColor) {
        setTextColor(settings.textColor);
      }
      if (settings.accentColor) {
        setAccentColor(settings.accentColor);
      }
      if (settings.autoSkipFrontMatter !== undefined) {
        setAutoSkipFrontMatter(settings.autoSkipFrontMatter);
      }
    } catch (error) {
      window.localStorage.removeItem("velocityReader.settings");
    }
  }, []);

  useEffect(() => {
    const seen = window.localStorage.getItem("velocityReader.onboarding");
    if (!seen) {
      setShowOnboarding(true);
    }
  }, []);

  useEffect(() => {
    const saved = window.localStorage.getItem("velocityReader.recent");
    if (!saved) {
      return;
    }

    try {
      const parsed = JSON.parse(saved) as RecentDoc[];
      if (Array.isArray(parsed)) {
        setRecentDocs(parsed);
      }
    } catch (error) {
      window.localStorage.removeItem("velocityReader.recent");
    }
  }, []);

  useEffect(() => {
    window.localStorage.setItem(
      "velocityReader.settings",
      JSON.stringify({
        wpm,
        rampWords,
        smartPacing,
        focusEnabled,
        fontSize,
        bgColor,
        pageBgColor,
        textColor,
        accentColor,
        autoSkipFrontMatter,
      })
    );
  }, [
    wpm,
    rampWords,
    smartPacing,
    focusEnabled,
    fontSize,
    bgColor,
    pageBgColor,
    textColor,
    accentColor,
    autoSkipFrontMatter,
  ]);

  useEffect(() => {
    const handler = (event: KeyboardEvent) => {
      if (isTypingTarget(event.target)) {
        return;
      }

      if (event.code === "Space") {
        event.preventDefault();
        setIsPlaying((prev) => !prev);
        return;
      }

      if (event.code === "ArrowLeft") {
        event.preventDefault();
        setCurrentIndex((prev) => Math.max(0, prev - 10));
        return;
      }

      if (event.code === "ArrowRight") {
        event.preventDefault();
        setCurrentIndex((prev) => Math.min(prev + 10, words.length - 1));
        return;
      }

      if (event.code === "KeyC") {
        event.preventDefault();
        setControlsOpen((prev) => !prev);
      }
    };

    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [words.length]);

  useEffect(() => {
    if (!progressKey) {
      return;
    }

    const savedProgress = window.localStorage.getItem(
      `velocityReader.progress.${progressKey}`
    );
    if (!savedProgress) {
      return;
    }

    try {
      const parsed = JSON.parse(savedProgress) as {
        index?: number;
        wordCount?: number;
      };
      if (
        typeof parsed.index === "number" &&
        parsed.index >= 0 &&
        parsed.wordCount === words.length
      ) {
        setCurrentIndex(parsed.index);
        setStatus("Resumed saved progress for this document.");
      }
    } catch (error) {
      window.localStorage.removeItem(`velocityReader.progress.${progressKey}`);
    }
  }, [progressKey, words.length]);

  useEffect(() => {
    setCurrentIndex(0);
    setIsPlaying(false);
  }, [rawText]);

  useEffect(() => {
    if (!isPlaying || words.length === 0) {
      return;
    }

    if (currentIndex + 1 >= words.length) {
      setIsPlaying(false);
      return;
    }

    const baseMs = getBaseMs(wpm, currentIndex, rampWords);
    const delay = getDelayMs(currentWord, baseMs, smartPacing);
    const tick = window.setTimeout(() => {
      setCurrentIndex((prev) => Math.min(prev + 1, words.length - 1));
    }, delay);

    return () => window.clearTimeout(tick);
  }, [
    isPlaying,
    currentIndex,
    currentWord,
    words.length,
    wpm,
    smartPacing,
    rampWords,
  ]);

  useEffect(() => {
    if (!progressKey || words.length === 0) {
      return;
    }

    window.localStorage.setItem(
      `velocityReader.progress.${progressKey}`,
      JSON.stringify({ index: currentIndex, wordCount: words.length })
    );
  }, [currentIndex, progressKey, words.length]);

  useEffect(() => {
    if (!docId || !docName || words.length === 0) {
      return;
    }

    const progress = Math.round(((currentIndex + 1) / words.length) * 100);
    updateRecentDocs({
      id: docId,
      name: docName,
      lastOpened: new Date().toISOString(),
      progress,
    });
  }, [currentIndex, docId, docName, words.length]);

  useEffect(() => {
    if (!controlsOpen && !pageBrowserOpen) {
      return;
    }
    const totalPages = pdfPageCount || pageSnippets.length;
    if (totalPages < 1) {
      return;
    }
    
    void (async () => {
      // Smart lazy loading: load pages around the currently selected/preview page
      // Load 20 pages before and 20 pages after the selected page
      const centerPage = previewPage !== null ? previewPage : 0;
      const rangeStart = Math.max(0, centerPage - 20);
      const rangeEnd = Math.min(totalPages, centerPage + 20);
      
      // Batch size for concurrent renders
      const batchSize = 3;
      
      for (let index = rangeStart; index < rangeEnd; index += batchSize) {
        const batch = Math.min(batchSize, rangeEnd - index);
        const promises = [];
        for (let i = 0; i < batch; i += 1) {
          const pageIndex = index + i;
          if (!thumbnailMap[pageIndex] && pageIndex < totalPages) {
            promises.push(renderThumbnailForPage(pageIndex));
          }
        }
        await Promise.all(promises);
      }
    })();
  }, [
    controlsOpen,
    pageBrowserOpen,
    previewPage,
    pdfPageCount,
    pageSnippets.length,
    thumbnailMap,
  ]);

  // Clear PDF from memory when page browser closes to reduce ram usage
  useEffect(() => {
    if (!pageBrowserOpen) {
      // Clear PDF from memory after a brief delay
      const timeout = setTimeout(() => {
        if (!pageBrowserOpen && pdfDocRef.current) {
          pdfDocRef.current = null;
        }
      }, 500);
      return () => clearTimeout(timeout);
    }
  }, [pageBrowserOpen]);

  const handleRewind = () => {
    setCurrentIndex((prev) => Math.max(0, prev - 10));
  };

  const handleRestart = () => {
    setCurrentIndex(0);
    setIsPlaying(false);
  };

  const handleDismissOnboarding = () => {
    window.localStorage.setItem("velocityReader.onboarding", "seen");
    setShowOnboarding(false);
  };

  const handleOpenFilePicker = () => {
    fileInputRef.current?.click();
  };

  const updateRecentDocs = (doc: RecentDoc) => {
    setRecentDocs((prev) => {
      const filtered = prev.filter((item) => item.id !== doc.id);
      const next = [doc, ...filtered].slice(0, 6);
      window.localStorage.setItem("velocityReader.recent", JSON.stringify(next));
      return next;
    });
  };

  const loadPdfForThumbnails = async (file: File) => {
    setThumbnailStatus("loading");
    setPageThumbnailUrl(null);
    setPdfPageCount(0);
    try {
      const pdfjs = (await import("pdfjs-dist/legacy/build/pdf.mjs")) as any;
      const workerSrc = new URL(
        "pdfjs-dist/legacy/build/pdf.worker.mjs",
        import.meta.url
      ).toString();
      pdfjs.GlobalWorkerOptions.workerSrc = workerSrc;

      const data = new Uint8Array(await file.arrayBuffer());
      const loadingTask = pdfjs.getDocument({ data });
      const pdf = await loadingTask.promise;
      pdfDocRef.current = pdf;
      setPdfPageCount(pdf.numPages);
      setThumbnailStatus("idle");
      setSelectedPage(0);
    } catch (error) {
      pdfDocRef.current = null;
      setPdfPageCount(0);
      setThumbnailStatus("error");
    }
  };

  const renderThumbnail = async (pageIndex: number) => {
    if (!pdfDocRef.current) {
      return null;
    }
    try {
      const page = await pdfDocRef.current.getPage(pageIndex + 1);
      // Higher quality (1.0x scale) for better readability
      const viewport = page.getViewport({ scale: 1.0 });
      const canvas = document.createElement("canvas");
      const context = canvas.getContext("2d");
      if (!context) {
        return;
      }
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);

      await page.render({ canvasContext: context, viewport }).promise;
      // Use JPEG compression for faster rendering
      const url = canvas.toDataURL("image/jpeg", 0.7);
      return url;
    } catch (error) {
      return null;
    }
  };

  const renderThumbnailForPage = async (pageIndex: number) => {
    if (thumbnailMap[pageIndex]) {
      return;
    }
    const url = await renderThumbnail(pageIndex);
    if (!url) {
      return;
    }
    setThumbnailMap((prev) => ({ ...prev, [pageIndex]: url }));
  };

  const handleUpload = async (file: File) => {
    setStatus("Uploading...");
    setWarning(null);
    setSuggestedStart(null);
    setSkippedToSuggested(false);
    setSelectedPage(0);
    setManualStartPercent(0);
    setThumbnailMap({});
    setPageThumbnailUrl(null);
    setPdfPageCount(0);
    setThumbnailPageCount(9);
    setDocId(getDocId(file));
    setDocName(file.name);
    pdfDocRef.current = null;
    void loadPdfForThumbnails(file);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const response = await fetch("/api/parse-pdf", {
        method: "POST",
        body: formData,
      });

      if (!response.ok) {
        const data = (await response.json()) as { error?: string; details?: string };
        const message = data.details ? `${data.error} (${data.details})` : data.error;
        throw new Error(message || "Upload failed");
      }

      const data = (await response.json()) as {
        text?: string;
        chapters?: Chapter[];
        pageSnippets?: PageSnippet[];
        tocEntries?: TocEntry[];
        wordCount?: number;
        warning?: string | null;
        suggestedStart?: SuggestedStart | null;
      };
      const nextText = data.text && data.text.trim() ? data.text : DEFAULT_TEXT;
      const nextWords = splitWords(nextText);
      setFullText(nextText);
      setRawText(nextText);
      setChapters(data.chapters ?? []);
      setPageSnippets(data.pageSnippets ?? []);
      setTocEntries(data.tocEntries ?? []);
      setSelectedPage(0);
      setActiveChapterId("all");
      setWarning(data.warning ?? null);
      setSuggestedStart(data.suggestedStart ?? null);
      updateRecentDocs({
        id: getDocId(file),
        name: file.name,
        lastOpened: new Date().toISOString(),
        progress: 0,
      });
      // Auto-open page browser so user can pick where to start
      // Small delay to ensure PDF is loaded into pdfDocRef
      setTimeout(() => {
        setThumbnailMap({});
        setControlsOpen(false);
        setPageBrowserOpen(true);
      }, 100);
      setStatus("Select where to start reading.");
    } catch (error) {
      const message = error instanceof Error ? error.message : "Upload failed.";
      setStatus(message);
    }
  };

  const handleClearProgress = () => {
    if (!progressKey) {
      return;
    }
    window.localStorage.removeItem(`velocityReader.progress.${progressKey}`);
    setCurrentIndex(0);
    setIsPlaying(false);
    setStatus("Saved progress cleared for this document.");
  };

  const handleClearUpload = () => {
    setFullText("");
    setRawText(DEFAULT_TEXT);
    setDocId("");
    setDocName("");
    setChapters([]);
    setPageSnippets([]);
    setTocEntries([]);
    setThumbnailMap({});
    setPdfPageCount(0);
    setCurrentIndex(0);
    setIsPlaying(false);
    setSuggestedStart(null);
    setWarning(null);
    setStatus("");
    pdfDocRef.current = null;
    if (fileInputRef.current) {
      fileInputRef.current.value = "";
    }
  };

  const handleSelectChapter = (chapterId: string) => {
    if (chapterId === "all") {
      setRawText(fullText);
      setActiveChapterId("all");
      setSkippedToSuggested(false);
      setStatus("Showing full document.");
      return;
    }

    const selected = chapters.find((chapter) => chapter.id === chapterId);
    if (!selected) {
      return;
    }

    const slice = fullWords
      .slice(selected.startIndex, selected.endIndex)
      .join(" ");
    setRawText(slice || fullText);
    setActiveChapterId(selected.id);
    setIsPlaying(false);
    setSkippedToSuggested(false);
    setStatus(`Selected: ${selected.title}`);
  };

  const handleUseSuggestedStart = () => {
    if (!suggestedStart) {
      return;
    }
    const slice = fullWords.slice(suggestedStart.startIndex).join(" ");
    setRawText(slice || fullText);
    setActiveChapterId("all");
    setSkippedToSuggested(true);
    setStatus(`Skipped to ${suggestedStart.title}.`);
  };

  const handleUsePageStart = () => {
    if (!selectedSnippet || fullWords.length === 0) {
      return;
    }
    setRawText(fullText);
    setCurrentIndex(selectedSnippet.startIndex);
    setActiveChapterId("all");
    setIsPlaying(false);
    setStatus(`Started from page ${selectedSnippet.pageIndex + 1}.`);
  };

  const handleUseManualStart = () => {
    if (fullWords.length === 0) {
      return;
    }
    setRawText(fullText);
    setCurrentIndex(manualStartIndex);
    setActiveChapterId("all");
    setIsPlaying(false);
    setSkippedToSuggested(false);
    setStatus("Started from manual position.");
  };

  const handleSelectTocEntry = (entry: TocEntry) => {
    const startIndex = pageSnippets[entry.pageIndex]?.startIndex ?? 0;
    const slice = fullWords.slice(startIndex).join(" ");
    setRawText(slice || fullText);
    setActiveChapterId(`toc-${entry.pageIndex}-${entry.title}`);
    setIsPlaying(false);
    setSkippedToSuggested(false);
    setStatus(`Jumped to ${entry.title}.`);
  };

  const handleUsePastedText = () => {
    const trimmed = pastedText.trim();
    if (!trimmed) {
      return;
    }
    setFullText(trimmed);
    setRawText(trimmed);
    setDocId(null);
    setDocName("Pasted text");
    setChapters([]);
    setPageSnippets([]);
    setSelectedPage(0);
    setThumbnailMap({});
    setPageThumbnailUrl(null);
    setSuggestedStart(null);
    setWarning(null);
    setStatus("Loaded pasted text.");
    setControlsOpen(false);
  };

  const themeStyle = {
    "--reader-bg": bgColor,
    "--reader-text": textColor,
    "--accent": accentColor,
    "--page-bg": pageBgColor,
  } as CSSProperties;

  return (
    <div
      className="min-h-screen bg-[color:var(--page-bg)] px-6 py-12 text-slate-900"
      style={themeStyle}
    >
      <div className="mx-auto flex w-full max-w-6xl items-center justify-end">
        <div className="relative">
          <button
            className="inline-flex items-center gap-2 rounded-full border border-slate-300 bg-white/80 px-4 py-2 text-sm font-semibold text-slate-700 shadow-sm transition hover:border-slate-900 hover:text-slate-900"
            onClick={() => setControlsOpen(true)}
            type="button"
            aria-label="Open controls"
          >
            <span className="flex h-8 w-8 items-center justify-center rounded-full bg-slate-900 text-white">
              <svg
                viewBox="0 0 24 24"
                className="h-4 w-4"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M3 6.5C3 5.1 4.1 4 5.5 4H20v15H6.5C4.6 19 3 17.4 3 15.5z" />
                <path d="M3 6.5V15.5" />
                <path d="M7 4v15" />
              </svg>
            </span>
            Book
          </button>
          {showOnboarding ? (
            <div className="absolute right-0 mt-3 w-64 rounded-2xl border border-slate-200 bg-white p-4 text-xs text-slate-600 shadow-lg">
              <p className="font-semibold text-slate-900">Start here</p>
              <p className="mt-2">
                Click the book to upload a PDF, paste text, or tweak your
                reading settings.
              </p>
              <button
                className="mt-3 w-full rounded-full border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-600 hover:border-slate-900 hover:text-slate-900"
                onClick={handleDismissOnboarding}
                type="button"
              >
                Got it
              </button>
            </div>
          ) : null}
        </div>
      </div>

      <main className="mx-auto mt-10 flex min-h-[70vh] w-full max-w-6xl items-center justify-center">
        <section className="flex h-full w-full max-w-[760px] flex-col rounded-3xl border border-slate-200/70 bg-[color:var(--reader-bg)] p-6 text-[color:var(--reader-text)] shadow-[0_25px_90px_-50px_rgba(15,23,42,0.35)]">
          <div className="flex items-center justify-between">
            <h2 className="text-xl font-semibold">Reader Stream</h2>
            <span className="text-sm text-slate-500">
              {currentIndex + 1} / {words.length || 1}
            </span>
          </div>

          <div className="mt-6 flex flex-1 flex-col items-center justify-center text-center">
            <div
              className="flex min-h-[140px] w-full max-w-[560px] items-center justify-center overflow-hidden rounded-[32px] border border-white/60 bg-white/50 px-10 py-12 font-semibold shadow-inner backdrop-blur"
              style={{ fontSize: `${fontSize}px`, lineHeight: 1.15 }}
            >
              <FocusWord
                word={currentWord}
                enabled={focusEnabled}
                maxLength={maxWordLength}
              />
            </div>
            <p className="mt-4 text-sm text-slate-500">
              Progress: {(progress * 100).toFixed(1)}%
            </p>
          </div>

          <div className="mt-6">
            <div className="h-2 w-full overflow-hidden rounded-full bg-white/40">
              <div
                className="h-full rounded-full bg-[color:var(--accent)] transition-all"
                style={{ width: `${progress * 100}%` }}
              />
            </div>
            <div className="mt-6 flex flex-wrap items-center gap-3">
              <button
                className="rounded-full bg-slate-900 px-5 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
                onClick={() => setIsPlaying((prev) => !prev)}
              >
                {isPlaying ? "Pause" : "Play"}
              </button>
              <button
                className="rounded-full border border-slate-900 px-5 py-2 text-sm font-semibold text-slate-900 transition hover:bg-slate-900 hover:text-white"
                onClick={handleRewind}
              >
                Rewind 10
              </button>
              <button
                className="rounded-full border border-slate-300 px-5 py-2 text-sm font-semibold text-slate-600 transition hover:border-slate-900 hover:text-slate-900"
                onClick={handleRestart}
              >
                Restart
              </button>
              {(pdfPageCount || pageSnippets.length) > 1 && (
                <button
                  className="rounded-full border border-slate-300 px-5 py-2 text-sm font-semibold text-slate-600 transition hover:border-slate-900 hover:text-slate-900"
                  onClick={() => setPageBrowserOpen(true)}
                >
                  Browse Pages
                </button>
              )}
            </div>
          </div>
        </section>
      </main>

      {controlsOpen ? (
        <div className="fixed inset-0 z-40 flex items-start justify-end bg-slate-900/20 p-6 backdrop-blur-sm">
          <section className="h-full w-full max-w-md overflow-y-auto rounded-3xl border border-slate-200/70 bg-white/95 p-6 shadow-[0_20px_80px_-40px_rgba(15,23,42,0.45)]">
            <div className="flex items-center justify-between">
              <h2 className="text-xl font-semibold text-slate-900">
                Upload + Controls
              </h2>
              <button
                className="rounded-full border border-slate-300 px-3 py-1 text-xs font-semibold text-slate-600 transition hover:border-slate-900 hover:text-slate-900"
                onClick={() => setControlsOpen(false)}
                type="button"
              >
                Close
              </button>
            </div>

          <div className="mt-6 space-y-5">
            {docName && (
              <div className="rounded-2xl border border-green-200 bg-green-50 px-4 py-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-sm font-medium text-green-800">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-green-500 text-white text-xs">✓</span>
                    Loaded: {docName}
                  </div>
                  <button
                    className="text-xs font-medium text-green-600 hover:text-red-600 transition"
                    onClick={handleClearUpload}
                    type="button"
                  >
                    Clear
                  </button>
                </div>
                <p className="mt-1 text-xs text-green-600">
                  {fullWords.length.toLocaleString()} words · {pdfPageCount || pageSnippets.length} pages
                </p>
              </div>
            )}

            <button
              className={`w-full rounded-2xl px-4 py-4 text-sm font-semibold transition ${
                (pdfPageCount || pageSnippets.length) >= 1
                  ? "bg-slate-900 text-white hover:bg-slate-700"
                  : "bg-slate-200 text-slate-400 cursor-not-allowed"
              }`}
              onClick={() => {
                if ((pdfPageCount || pageSnippets.length) >= 1) {
                  setControlsOpen(false);
                  setPageBrowserOpen(true);
                }
              }}
              disabled={(pdfPageCount || pageSnippets.length) < 1}
              type="button"
            >
              {(pdfPageCount || pageSnippets.length) >= 1 
                ? "📖 Browse Pages — Pick where to start"
                : "📖 Browse Pages — Upload a PDF first"}
            </button>

            <label className="block">
              <span className="text-sm font-medium text-slate-600">
                PDF upload
              </span>
              <input
                type="file"
                accept="application/pdf"
                ref={fileInputRef}
                className="mt-2 block w-full rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm file:mr-4 file:rounded-full file:border-0 file:bg-slate-900 file:px-4 file:py-2 file:text-xs file:font-semibold file:text-white hover:file:bg-slate-700"
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) {
                    handleUpload(file);
                  }
                }}
              />
              {status ? (
                <p className="mt-2 text-xs text-slate-500">{status}</p>
              ) : null}
              {warning ? (
                <p className="mt-2 text-xs text-amber-600">{warning}</p>
              ) : null}
            </label>

            <div className="rounded-2xl border border-slate-200 bg-white/80 px-4 py-3">
              <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                <span>Paste text</span>
                <span className="text-xs text-slate-400">Plain text only</span>
              </div>
              <textarea
                value={pastedText}
                onChange={(event) => setPastedText(event.target.value)}
                rows={5}
                placeholder="Paste any text here to speed read without a PDF..."
                className="mt-3 w-full rounded-2xl border border-slate-200 bg-white px-3 py-2 text-sm text-slate-700"
              />
              <button
                className="mt-3 w-full rounded-2xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-900 hover:text-slate-900"
                onClick={handleUsePastedText}
                type="button"
              >
                Use pasted text
              </button>
            </div>

            {recentDocs.length > 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white/80 px-4 py-3">
                <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                  <span>Recent PDFs</span>
                  <div className="flex gap-2">
                    <button
                      className="text-xs font-semibold text-slate-500 hover:text-slate-900"
                      onClick={handleOpenFilePicker}
                      type="button"
                    >
                      Re-upload
                    </button>
                    <button
                      className="text-xs font-semibold text-slate-500 hover:text-red-600"
                      onClick={() => {
                        setRecentDocs([]);
                        window.localStorage.removeItem("velocityReader.recent");
                      }}
                      type="button"
                    >
                      Clear
                    </button>
                  </div>
                </div>
                <div className="mt-3 space-y-2 text-xs text-slate-500">
                  {recentDocs.map((doc) => (
                    <div
                      key={doc.id}
                      className="flex items-center justify-between rounded-xl border border-slate-100 bg-white px-3 py-2"
                    >
                      <span className="max-w-[180px] truncate">
                        {doc.name}
                      </span>
                      <span>{doc.progress}%</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}

            <div>
              <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                <span>Words per minute</span>
                <span className="text-slate-900">{wpm} WPM</span>
              </div>
              <input
                type="range"
                min={120}
                max={900}
                step={10}
                value={wpm}
                onChange={(event) => setWpm(Number(event.target.value))}
                className="mt-3 w-full accent-slate-900"
              />
              <p className="mt-2 text-xs text-slate-500">
                {baseMsPerWord} ms per base word
              </p>
            </div>

            <div>
              <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                <span>Font size</span>
                <span className="text-slate-900">{fontSize}px</span>
              </div>
              <input
                type="range"
                min={32}
                max={64}
                step={2}
                value={fontSize}
                onChange={(event) => setFontSize(Number(event.target.value))}
                className="mt-3 w-full accent-slate-900"
              />
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
                <input
                  type="checkbox"
                  checked={smartPacing}
                  onChange={(event) => setSmartPacing(event.target.checked)}
                  className="h-4 w-4 accent-slate-900"
                />
                Smart pacing
              </label>
              <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
                <span className="flex-1">Ramp-in words</span>
                <input
                  type="number"
                  min={0}
                  max={60}
                  value={rampWords}
                  onChange={(event) => setRampWords(Number(event.target.value))}
                  className="w-20 rounded-xl border border-slate-200 px-2 py-1 text-right text-sm"
                />
              </label>
            </div>

            {chapters.length > 0 ? (
              <div>
                <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                  <span>Chapter selection</span>
                  <span className="text-xs text-slate-400">
                    {chapters.length} detected
                  </span>
                </div>
                <div className="mt-3 max-h-64 space-y-3 overflow-auto rounded-2xl border border-slate-200 bg-white/80 p-3">
                  {suggestedStart ? (
                    <button
                      className={`w-full rounded-2xl border px-3 py-2 text-left text-sm transition ${
                        skippedToSuggested
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-amber-200 bg-amber-50 text-slate-700 hover:border-amber-400"
                      }`}
                      onClick={handleUseSuggestedStart}
                      type="button"
                    >
                      <div className="flex items-center justify-between">
                        <span className="font-semibold">Suggested start</span>
                        <span className="text-xs opacity-80">
                          {suggestedStart.title}
                        </span>
                      </div>
                      <p className="mt-2 text-xs opacity-80">
                        {suggestedStart.reason}
                      </p>
                    </button>
                  ) : null}
                  <button
                    className={`w-full rounded-2xl border px-3 py-2 text-left text-sm transition ${
                      activeChapterId === "all"
                        ? "border-slate-900 bg-slate-900 text-white"
                        : "border-slate-200 bg-white text-slate-700 hover:border-slate-900"
                    }`}
                    onClick={() => handleSelectChapter("all")}
                    type="button"
                  >
                    <div className="flex items-center justify-between">
                      <span className="font-semibold">All content</span>
                      <span className="text-xs opacity-80">
                        {fullWords.length} words
                      </span>
                    </div>
                    <p className="mt-2 text-xs opacity-80">{allPreview}</p>
                  </button>
                  {chapters.map((chapter) => (
                    <button
                      key={chapter.id}
                      className={`w-full rounded-2xl border px-3 py-2 text-left text-sm transition ${
                        activeChapterId === chapter.id
                          ? "border-slate-900 bg-slate-900 text-white"
                          : "border-slate-200 bg-white text-slate-700 hover:border-slate-900"
                      }`}
                      onClick={() => handleSelectChapter(chapter.id)}
                      type="button"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold">{chapter.title}</span>
                        <span className="text-xs opacity-80">
                          {chapter.wordCount} words
                        </span>
                      </div>
                      <p className="mt-2 text-xs opacity-80">
                        {chapter.preview}
                      </p>
                    </button>
                  ))}
                </div>
              </div>
            ) : (
              <div className="rounded-2xl border border-dashed border-slate-200 bg-white/70 px-4 py-3 text-xs text-slate-500">
                No chapters detected yet. This PDF may not include bookmarks or
                clear headings.
              </div>
            )}

            {tocEntries.length > 0 ? (
              <div className="rounded-2xl border border-slate-200 bg-white/80 px-4 py-3">
                <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                  <span>Table of contents</span>
                  <span className="text-xs text-slate-400">
                    {tocEntries.length} items
                  </span>
                </div>
                <div className="mt-3 max-h-56 space-y-2 overflow-auto">
                  {tocEntries.map((entry, index) => (
                    <button
                      key={`${entry.title}-${index}`}
                      className="w-full rounded-xl border border-slate-200 bg-white px-3 py-2 text-left text-xs text-slate-600 transition hover:border-slate-900"
                      onClick={() => handleSelectTocEntry(entry)}
                      type="button"
                    >
                      <div className="flex items-center justify-between gap-3">
                        <span className="font-semibold text-slate-800">
                          {entry.title}
                        </span>
                        <span className="text-[10px] text-slate-400">
                          Page {entry.pageIndex + 1}
                        </span>
                      </div>
                    </button>
                  ))}
                </div>
              </div>
            ) : null}

            <div className="rounded-2xl border border-slate-200 bg-white/80 px-4 py-3">
              {pageSnippets.length > 1 ? (
                <>
                  <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                    <span>Manual start (by page)</span>
                    <span className="text-xs text-slate-400">
                      {pdfPageCount || pageSnippets.length} pages
                    </span>
                  </div>
                  <input
                    type="range"
                    min={1}
                    max={Math.max(pageSnippets.length, 1)}
                    step={1}
                    value={selectedPageNumber}
                    onChange={(event) => {
                      const nextValue = Number(event.target.value) - 1;
                      const safeIndex = Math.max(
                        0,
                        Math.min(nextValue, pageSnippets.length - 1)
                      );
                      setSelectedPage(safeIndex);
                    }}
                    className="mt-3 w-full accent-slate-900"
                  />
                  <p className="mt-2 text-xs text-slate-500">
                    Page {selectedPageNumber}
                    {selectedSnippet
                      ? ` · ${selectedSnippet.wordCount} words`
                      : ""}
                  </p>
                  <div className="mt-3 overflow-hidden rounded-2xl border border-slate-200 bg-white">
                    {selectedThumbnail ? (
                      <img
                        src={selectedThumbnail}
                        alt={`Page ${selectedPageNumber} preview`}
                        className="h-auto w-full"
                      />
                    ) : (
                      <div className="flex h-36 items-center justify-center text-xs text-slate-400">
                        {thumbnailStatus === "loading"
                          ? "Rendering page preview..."
                          : "Preview unavailable."}
                      </div>
                    )}
                  </div>
                  <p className="mt-2 text-xs text-slate-500">
                    {selectedSnippet?.preview || "Preview unavailable."}
                  </p>
                  <button
                    className="mt-3 w-full rounded-2xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-900 hover:text-slate-900"
                    onClick={handleUsePageStart}
                    type="button"
                  >
                    Start from this page
                  </button>
                </>
              ) : (
                <>
                  <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                    <span>Manual start (by position)</span>
                    <span className="text-xs text-slate-400">
                      {fullWords.length} words
                    </span>
                  </div>
                  <input
                    type="range"
                    min={0}
                    max={100}
                    step={1}
                    value={manualStartPercent}
                    onChange={(event) => setManualStartPercent(Number(event.target.value))}
                    className="mt-3 w-full accent-slate-900"
                  />
                  <p className="mt-2 text-xs text-slate-500">
                    {manualStartPercent}% - word {manualStartIndex + 1}
                  </p>
                  <p className="mt-2 text-xs text-slate-500">{manualPreview}</p>
                  <button
                    className="mt-3 w-full rounded-2xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-900 hover:text-slate-900"
                    onClick={handleUseManualStart}
                    type="button"
                  >
                    Start from here
                  </button>
                </>
              )}
            </div>

            {pageSnippets.length > 1 ? (
              <div className="rounded-2xl border border-slate-200 bg-white/80 px-4 py-3">
                <div className="flex items-center justify-between text-sm font-medium text-slate-600">
                  <span>Page thumbnails</span>
                  <span className="text-xs text-slate-400">
                    Showing {Math.min(thumbnailPageCount, pageSnippets.length)} of {pageSnippets.length}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-3 gap-2">
                  {pageSnippets
                    .slice(0, thumbnailPageCount)
                    .map((snippet) => (
                      <button
                        key={snippet.pageIndex}
                        className={`group rounded-xl border p-1 text-left transition ${
                          selectedPage === snippet.pageIndex
                            ? "border-slate-900"
                            : "border-slate-200 hover:border-slate-400"
                        }`}
                        onClick={() => setSelectedPage(snippet.pageIndex)}
                        type="button"
                      >
                        <div className="aspect-[3/4] w-full overflow-hidden rounded-lg bg-white">
                          {thumbnailMap[snippet.pageIndex] ? (
                            <img
                              src={thumbnailMap[snippet.pageIndex]}
                              alt={`Page ${snippet.pageIndex + 1}`}
                              className="h-full w-full object-cover"
                            />
                          ) : (
                            <div className="flex h-full items-center justify-center text-[10px] text-slate-400">
                              {thumbnailStatus === "loading"
                                ? "Loading..."
                                : "No preview"}
                            </div>
                          )}
                        </div>
                        <div className="mt-1 text-[10px] text-slate-500">
                          Page {snippet.pageIndex + 1}
                        </div>
                      </button>
                    ))}
                </div>
                {thumbnailPageCount < pageSnippets.length ? (
                  <button
                    className="mt-3 w-full rounded-2xl border border-slate-300 px-4 py-2 text-xs font-semibold text-slate-700 transition hover:border-slate-900 hover:text-slate-900"
                    onClick={() => setThumbnailPageCount((prev) => prev + 9)}
                    type="button"
                  >
                    Load more pages
                  </button>
                ) : null}
              </div>
            ) : null}

            <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={autoSkipFrontMatter}
                onChange={(event) => setAutoSkipFrontMatter(event.target.checked)}
                className="h-4 w-4 accent-slate-900"
              />
              Auto-skip front matter
            </label>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="space-y-2 text-sm font-medium text-slate-600">
                Page
                <input
                  type="color"
                  value={pageBgColor}
                  onChange={(event) => setPageBgColor(event.target.value)}
                  className="h-10 w-full cursor-pointer rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-2 text-sm font-medium text-slate-600">
                Background
                <input
                  type="color"
                  value={bgColor}
                  onChange={(event) => setBgColor(event.target.value)}
                  className="h-10 w-full cursor-pointer rounded-xl border border-slate-200"
                />
              </label>
            </div>

            <div className="grid gap-3 md:grid-cols-2">
              <label className="space-y-2 text-sm font-medium text-slate-600">
                Text
                <input
                  type="color"
                  value={textColor}
                  onChange={(event) => setTextColor(event.target.value)}
                  className="h-10 w-full cursor-pointer rounded-xl border border-slate-200"
                />
              </label>
              <label className="space-y-2 text-sm font-medium text-slate-600">
                Accent
                <input
                  type="color"
                  value={accentColor}
                  onChange={(event) => setAccentColor(event.target.value)}
                  className="h-10 w-full cursor-pointer rounded-xl border border-slate-200"
                />
              </label>
            </div>

            <label className="flex items-center gap-3 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-700">
              <input
                type="checkbox"
                checked={focusEnabled}
                onChange={(event) => setFocusEnabled(event.target.checked)}
                className="h-4 w-4 accent-slate-900"
              />
              Focus highlight
            </label>

            <button
              className="w-full rounded-2xl border border-slate-300 px-4 py-3 text-sm font-semibold text-slate-600 transition hover:border-slate-900 hover:text-slate-900"
              onClick={handleClearProgress}
              type="button"
            >
              Clear saved progress
            </button>
          </div>
        </section>
          <button
            className="absolute inset-0 -z-10 h-full w-full cursor-default"
            onClick={() => setControlsOpen(false)}
            type="button"
            aria-label="Close controls"
          />
        </div>
      ) : null}

      {pageBrowserOpen && (
        <div className="fixed inset-0 z-50 flex flex-col bg-slate-100">
          <div className="flex items-center justify-between border-b border-slate-300 bg-white px-6 py-4 shadow-sm">
            <div>
              <h2 className="text-lg font-semibold text-slate-900">
                {docName || "PDF Viewer"}
              </h2>
              <p className="text-sm text-slate-500">
                Double-click any page to start reading from there
              </p>
            </div>
            <button
              className="rounded-full bg-slate-900 px-5 py-2 text-sm font-semibold text-white transition hover:bg-slate-700"
              onClick={() => {
                setPageBrowserOpen(false);
                setPreviewPage(null);
              }}
              type="button"
            >
              Close
            </button>
          </div>

          <div className="flex-1 overflow-y-auto bg-slate-200 p-8">
            <div className="mx-auto flex max-w-3xl flex-col items-center gap-6">
              {Array.from({ length: pdfPageCount || pageSnippets.length }, (_, pageIndex) => {
                const snippet = pageSnippets[pageIndex];
                // Estimate word offset if snippet not available
                const estimatedStartIndex = snippet?.startIndex 
                  ?? Math.round((pageIndex / Math.max(pdfPageCount, 1)) * fullWords.length);
                return (
                  <div
                    key={pageIndex}
                    className="group relative w-full cursor-pointer"
                    onMouseEnter={() => {
                      setPreviewPage(pageIndex);
                      // Load this page and nearby pages when scrolling into view
                      const totalPages = pdfPageCount || pageSnippets.length;
                      const rangeStart = Math.max(0, pageIndex - 5);
                      const rangeEnd = Math.min(totalPages, pageIndex + 5);
                      for (let i = rangeStart; i < rangeEnd; i += 1) {
                        if (!thumbnailMap[i]) {
                          void renderThumbnailForPage(i);
                        }
                      }
                    }}
                    onDoubleClick={() => {
                      setRawText(fullText);
                      setCurrentIndex(estimatedStartIndex);
                      setActiveChapterId("all");
                      setIsPlaying(false);
                      setPageBrowserOpen(false);
                      setPreviewPage(null);
                      setStatus(`Starting from page ${pageIndex + 1}.`);
                    }}
                  >
                    <div className="absolute -left-16 top-4 text-sm font-medium text-slate-400">
                      {pageIndex + 1}
                    </div>
                    <div className="overflow-hidden rounded-lg bg-white shadow-lg ring-1 ring-slate-200 transition group-hover:ring-2 group-hover:ring-blue-500 group-hover:shadow-xl">
                      {thumbnailMap[pageIndex] ? (
                        <img
                          src={thumbnailMap[pageIndex]}
                          alt={`Page ${pageIndex + 1}`}
                          className="w-full"
                        />
                      ) : (
                        <div className="aspect-[3/4] flex items-center justify-center p-8 text-sm text-slate-400">
                          {thumbnailStatus === "loading" ? "Loading..." : `Page ${pageIndex + 1}`}
                        </div>
                      )}
                    </div>
                    <div className="absolute inset-0 flex items-center justify-center opacity-0 transition group-hover:opacity-100">
                      <div className="rounded-full bg-blue-600 px-4 py-2 text-sm font-semibold text-white shadow-lg">
                        Double-click to start here
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
