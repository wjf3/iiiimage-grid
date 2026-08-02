"use client";

import {
  FormEvent,
  PointerEvent as ReactPointerEvent,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";

type PublicTile = {
  id: string;
  row: number;
  column: number;
  prompt: string;
  revision: number;
  createdAt: string;
  image: string;
};

type Selection = { row: number; column: number };

const COLUMNS = 40;
const ROWS = 25;
const PLOT_SIZE = 100;
const LINE_SIZE = 1;
const WORLD_WIDTH = COLUMNS * PLOT_SIZE + (COLUMNS + 1) * LINE_SIZE;
const WORLD_HEIGHT = ROWS * PLOT_SIZE + (ROWS + 1) * LINE_SIZE;
const MIN_ZOOM = 0.18;
const MAX_ZOOM = 3;

function tileKey(row: number, column: number) {
  return `${row}:${column}`;
}

async function parseResponse<T>(response: Response): Promise<T> {
  const text = await response.text();
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error(`The server returned an invalid response (${response.status}).`);
  }
}

export default function GridCanvas() {
  const viewportRef = useRef<HTMLDivElement>(null);
  const promptRef = useRef<HTMLInputElement>(null);
  const dragRef = useRef<{
    pointerId: number;
    x: number;
    y: number;
    left: number;
    top: number;
  } | null>(null);
  const didDragRef = useRef(false);
  const hasPositionedRef = useRef(false);
  const [tiles, setTiles] = useState<Record<string, PublicTile>>({});
  const [selection, setSelection] = useState<Selection | null>(null);
  const [prompt, setPrompt] = useState("");
  const [zoom, setZoom] = useState(1);
  const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
  const [isLoading, setIsLoading] = useState(true);
  const [isGenerating, setIsGenerating] = useState(false);
  const [error, setError] = useState("");
  const [hideGrid, setHideGrid] = useState(false);

  const cells = useMemo(
    () => Array.from({ length: ROWS * COLUMNS }, (_, index) => ({
      row: Math.floor(index / COLUMNS),
      column: index % COLUMNS,
    })),
    [],
  );

  const loadGrid = useCallback(async () => {
    try {
      const response = await fetch("/api/grid", { cache: "no-store" });
      const result = await parseResponse<{ tiles?: PublicTile[]; error?: string }>(response);
      if (!response.ok || !result.tiles) throw new Error(result.error || "The grid could not be loaded.");
      setTiles(Object.fromEntries(result.tiles.map((tile) => [tileKey(tile.row, tile.column), tile])));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The grid could not be loaded.");
    } finally {
      setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadGrid();
  }, [loadGrid]);

  useLayoutEffect(() => {
    const viewport = viewportRef.current;
    if (!viewport) return;

    const updateViewport = () => {
      setViewportSize({ width: viewport.clientWidth, height: viewport.clientHeight });
      if (hasPositionedRef.current) return;
      const fitZoom = Math.max(
        MIN_ZOOM,
        Math.min(0.72, (viewport.clientWidth - 72) / WORLD_WIDTH, (viewport.clientHeight - 118) / WORLD_HEIGHT),
      );
      setZoom(fitZoom);
      hasPositionedRef.current = true;
    };

    updateViewport();
    const observer = new ResizeObserver(updateViewport);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, []);

  const applyZoom = useCallback((nextZoom: number) => {
    const viewport = viewportRef.current;
    if (!viewport) return;
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, nextZoom));
    const currentOffsetX = Math.max(0, (viewport.clientWidth - WORLD_WIDTH * zoom) / 2);
    const currentOffsetY = Math.max(0, (viewport.clientHeight - WORLD_HEIGHT * zoom) / 2);
    const centerX = (viewport.scrollLeft + viewport.clientWidth / 2 - currentOffsetX) / zoom;
    const centerY = (viewport.scrollTop + viewport.clientHeight / 2 - currentOffsetY) / zoom;
    setZoom(clamped);
    requestAnimationFrame(() => {
      const nextOffsetX = Math.max(0, (viewport.clientWidth - WORLD_WIDTH * clamped) / 2);
      const nextOffsetY = Math.max(0, (viewport.clientHeight - WORLD_HEIGHT * clamped) / 2);
      viewport.scrollLeft = centerX * clamped + nextOffsetX - viewport.clientWidth / 2;
      viewport.scrollTop = centerY * clamped + nextOffsetY - viewport.clientHeight / 2;
    });
  }, [zoom]);

  const selectPlot = useCallback((row: number, column: number) => {
    if (didDragRef.current) return;
    setSelection({ row, column });
    setPrompt("");
    setError("");
    requestAnimationFrame(() => promptRef.current?.focus());
  }, []);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    const viewport = viewportRef.current;
    if (!viewport) return;
    dragRef.current = {
      pointerId: event.pointerId,
      x: event.clientX,
      y: event.clientY,
      left: viewport.scrollLeft,
      top: viewport.scrollTop,
    };
    didDragRef.current = false;
    viewport.setPointerCapture(event.pointerId);
  };

  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current;
    const viewport = viewportRef.current;
    if (!drag || !viewport || drag.pointerId !== event.pointerId) return;
    const deltaX = event.clientX - drag.x;
    const deltaY = event.clientY - drag.y;
    if (Math.hypot(deltaX, deltaY) > 4) didDragRef.current = true;
    if (didDragRef.current) {
      viewport.scrollLeft = drag.left - deltaX;
      viewport.scrollTop = drag.top - deltaY;
    }
  };

  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const viewport = viewportRef.current;
    if (viewport?.hasPointerCapture(event.pointerId)) viewport.releasePointerCapture(event.pointerId);
    dragRef.current = null;
    requestAnimationFrame(() => {
      didDragRef.current = false;
    });
  };

  const generate = async (event: FormEvent) => {
    event.preventDefault();
    if (!selection || !prompt.trim() || isGenerating) return;
    setIsGenerating(true);
    setError("");
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...selection, prompt }),
      });
      const result = await parseResponse<{ tile?: PublicTile; error?: string }>(response);
      if (!response.ok || !result.tile) throw new Error(result.error || "The plot could not be generated.");
      setTiles((current) => ({
        ...current,
        [tileKey(result.tile!.row, result.tile!.column)]: result.tile!,
      }));
      setPrompt("");
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "The plot could not be generated.");
    } finally {
      setIsGenerating(false);
      requestAnimationFrame(() => promptRef.current?.focus());
    }
  };

  const generatedCount = Object.keys(tiles).length;
  const selectedTile = selection ? tiles[tileKey(selection.row, selection.column)] : undefined;
  const scaledWidth = WORLD_WIDTH * zoom;
  const scaledHeight = WORLD_HEIGHT * zoom;
  const canvasWidth = Math.max(viewportSize.width, scaledWidth);
  const canvasHeight = Math.max(viewportSize.height, scaledHeight);
  const canvasOffsetX = Math.max(0, (viewportSize.width - scaledWidth) / 2);
  const canvasOffsetY = Math.max(0, (viewportSize.height - scaledHeight) / 2);

  return (
    <main className="app-shell">
      <header className="topbar">
        <div className="brand">iiiimage grid</div>
        <div className="counter">{generatedCount.toLocaleString()} / 1,000</div>
      </header>

      <div
        ref={viewportRef}
        className={`canvas-viewport${didDragRef.current ? " is-dragging" : ""}`}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div className="canvas-sizer" style={{ width: canvasWidth, height: canvasHeight }}>
          <div
            className={`plot-grid${hideGrid ? " grid-hidden" : ""}`}
            style={{ left: canvasOffsetX, top: canvasOffsetY, transform: `scale(${zoom})` }}
            aria-label="1,000 plot image grid"
          >
            {cells.map(({ row, column }) => {
              const key = tileKey(row, column);
              const tile = tiles[key];
              const isSelected = selection?.row === row && selection.column === column;
              return (
                <button
                  type="button"
                  key={key}
                  className={`plot${tile ? " has-image" : ""}${isSelected ? " is-selected" : ""}`}
                  onClick={() => selectPlot(row, column)}
                  aria-label={`Plot ${column + 1}, ${row + 1}${tile ? `: ${tile.prompt}` : ": empty"}`}
                >
                  {tile ? <img src={tile.image} alt="" draggable={false} /> : null}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <aside className="view-controls" aria-label="Canvas controls">
        <button type="button" onClick={() => applyZoom(zoom / 1.25)} aria-label="Zoom out">−</button>
        <span>{Math.round(zoom * 100)}%</span>
        <button type="button" onClick={() => applyZoom(zoom * 1.25)} aria-label="Zoom in">+</button>
        <button
          type="button"
          className={hideGrid ? "active" : ""}
          onClick={() => setHideGrid((current) => !current)}
          title="Hide the interface grid to inspect image continuity"
        >
          {hideGrid ? "show grid" : "hide grid"}
        </button>
      </aside>

      {isLoading ? <div className="loading-note">opening canvas…</div> : null}

      {selection ? (
        <form className={`prompt-dock${error ? " has-error" : ""}`} onSubmit={generate}>
          <div className="plot-coordinate">
            <span>plot</span>
            {selection.column + 1}, {selection.row + 1}
            {selectedTile ? <span className="regenerate-label">regenerate</span> : null}
          </div>
          <input
            ref={promptRef}
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            placeholder={selectedTile ? "Describe a new image for this plot…" : "Describe what should happen in this plot…"}
            disabled={isGenerating}
            maxLength={4000}
          />
          <button type="submit" disabled={!prompt.trim() || isGenerating}>
            {isGenerating ? "generating…" : "generate"}
          </button>
          {error ? <div className="error-message">{error}</div> : null}
        </form>
      ) : (
        <div className="empty-instruction">click any plot to begin</div>
      )}
    </main>
  );
}
