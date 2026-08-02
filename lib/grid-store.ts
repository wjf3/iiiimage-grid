import "server-only";

import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";
import { GRID_COLUMNS, GRID_ROWS } from "./constants";

export type StoredTile = {
  id: string;
  row: number;
  column: number;
  prompt: string;
  fileName: string;
  revision: number;
  createdAt: string;
};

type GridManifest = {
  columns: number;
  rows: number;
  tiles: Record<string, StoredTile>;
};

const dataDirectory = process.env.IIIIMAGE_DATA_DIR
  ? path.resolve(process.env.IIIIMAGE_DATA_DIR)
  : path.join(process.cwd(), "data");
const tileDirectory = path.join(dataDirectory, "tiles");
const manifestPath = path.join(dataDirectory, "grid.json");

function coordinateKey(row: number, column: number) {
  return `${row}:${column}`;
}

function emptyManifest(): GridManifest {
  return { columns: GRID_COLUMNS, rows: GRID_ROWS, tiles: {} };
}

async function ensureStorage() {
  await mkdir(tileDirectory, { recursive: true });
}

export async function readManifest(): Promise<GridManifest> {
  await ensureStorage();

  try {
    const parsed = JSON.parse(await readFile(manifestPath, "utf8")) as GridManifest;
    return {
      columns: GRID_COLUMNS,
      rows: GRID_ROWS,
      tiles: parsed.tiles ?? {},
    };
  } catch (caught) {
    const code = caught instanceof Error && "code" in caught ? caught.code : undefined;
    if (code === "ENOENT") return emptyManifest();
    throw caught;
  }
}

async function writeManifest(manifest: GridManifest) {
  await ensureStorage();
  const temporaryPath = `${manifestPath}.${crypto.randomUUID()}.tmp`;
  await writeFile(temporaryPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  await rename(temporaryPath, manifestPath);
}

export async function listTiles() {
  const manifest = await readManifest();
  return Object.values(manifest.tiles).map(toPublicTile);
}

export function toPublicTile(tile: StoredTile) {
  return {
    id: tile.id,
    row: tile.row,
    column: tile.column,
    prompt: tile.prompt,
    revision: tile.revision,
    createdAt: tile.createdAt,
    image: `/api/tiles/${tile.fileName}`,
  };
}

export async function getTile(row: number, column: number) {
  const manifest = await readManifest();
  return manifest.tiles[coordinateKey(row, column)] ?? null;
}

export async function getTilesAt(coordinates: Array<{ row: number; column: number }>) {
  const manifest = await readManifest();
  return coordinates.map(({ row, column }) => ({
    row,
    column,
    tile: manifest.tiles[coordinateKey(row, column)] ?? null,
  }));
}

export async function readTileImage(tile: StoredTile) {
  return readFile(path.join(tileDirectory, tile.fileName));
}

export async function readTileImageByFileName(fileName: string) {
  if (!/^r\d+-c\d+-v\d+-[a-f0-9-]+\.webp$/.test(fileName)) return null;

  try {
    return await readFile(path.join(tileDirectory, fileName));
  } catch (caught) {
    const code = caught instanceof Error && "code" in caught ? caught.code : undefined;
    if (code === "ENOENT") return null;
    throw caught;
  }
}

export async function saveTile(input: {
  row: number;
  column: number;
  prompt: string;
  image: Buffer;
}) {
  const manifest = await readManifest();
  const key = coordinateKey(input.row, input.column);
  const previous = manifest.tiles[key];
  const revision = (previous?.revision ?? 0) + 1;
  const id = crypto.randomUUID();
  const fileName = `r${input.row}-c${input.column}-v${revision}-${id}.webp`;
  const tile: StoredTile = {
    id,
    row: input.row,
    column: input.column,
    prompt: input.prompt,
    fileName,
    revision,
    createdAt: new Date().toISOString(),
  };

  await ensureStorage();
  await writeFile(path.join(tileDirectory, fileName), input.image);
  manifest.tiles[key] = tile;
  await writeManifest(manifest);
  return toPublicTile(tile);
}
