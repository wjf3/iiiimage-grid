import { GoogleGenAI } from "@google/genai";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const baseUrl = process.env.SEAM_TEST_URL || "http://localhost:3002";
const outputDirectory = path.resolve("work", "seam-tests", "shared-patch");
const inputCellSize = 512;
const analysisSize = 384;

const cases = [
  { id: "organic-landscape", row: 5, column: 5, prompt: "a crisp aerial river landscape" },
  { id: "hard-edge-architecture", row: 5, column: 15, prompt: "a razor-sharp modernist facade" },
  { id: "graphic-pattern", row: 5, column: 25, prompt: "a precise high-contrast graphic pattern" },
  { id: "photographic-interior", row: 5, column: 35, prompt: "a continuous contemporary library interior" },
];

function pixelMae(first, second) {
  let total = 0;
  for (let index = 0; index < first.length; index += 1) total += Math.abs(first[index] - second[index]);
  return total / first.length;
}

async function rawImage(input, size = analysisSize) {
  return sharp(input).resize(size, size, { fit: "fill" }).removeAlpha().raw().toBuffer();
}

async function loadGrid() {
  const response = await fetch(`${baseUrl}/api/grid`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Grid request failed (${response.status}).`);
  return response.json();
}

async function loadTile(tile) {
  const response = await fetch(new URL(tile.image, baseUrl));
  if (!response.ok) throw new Error(`Tile request failed (${response.status}).`);
  return Buffer.from(await response.arrayBuffer());
}

async function createBoard(testCase, byCoordinate) {
  const composites = [];
  const originals = new Map();
  for (let boardRow = 0; boardRow < 3; boardRow += 1) {
    for (let boardColumn = 0; boardColumn < 3; boardColumn += 1) {
      if (boardRow === 1 && boardColumn === 1) continue;
      const tile = byCoordinate.get(`${testCase.row + boardRow - 1}:${testCase.column + boardColumn - 1}`);
      if (!tile) throw new Error(`Missing ${testCase.id} neighbor ${boardColumn},${boardRow}.`);
      const source = await loadTile(tile);
      originals.set(`${boardRow}:${boardColumn}`, source);
      composites.push({
        input: await sharp(source).resize(inputCellSize, inputCellSize, { fit: "fill" }).png().toBuffer(),
        left: boardColumn * inputCellSize,
        top: boardRow * inputCellSize,
      });
    }
  }
  const blank = await sharp({ create: { width: inputCellSize, height: inputCellSize, channels: 3, background: "#d7d7d2" } }).png().toBuffer();
  composites.push({ input: blank, left: inputCellSize, top: inputCellSize });
  const board = await sharp({
    create: { width: inputCellSize * 3, height: inputCellSize * 3, channels: 3, background: "#f7f7f4" },
  }).composite(composites).png().toBuffer();
  return { board, originals };
}

async function splitOutput(output) {
  const metadata = await sharp(output).metadata();
  if (!metadata.width || !metadata.height) throw new Error("Unreadable generated patch.");
  const x = [0, Math.floor(metadata.width / 3), Math.floor((metadata.width * 2) / 3), metadata.width];
  const y = [0, Math.floor(metadata.height / 3), Math.floor((metadata.height * 2) / 3), metadata.height];
  const cells = new Map();
  for (let row = 0; row < 3; row += 1) {
    for (let column = 0; column < 3; column += 1) {
      cells.set(`${row}:${column}`, await sharp(output)
        .extract({ left: x[column], top: y[row], width: x[column + 1] - x[column], height: y[row + 1] - y[row] })
        .png()
        .toBuffer());
    }
  }
  return cells;
}

function verticalBoundaryMae(left, right) {
  let total = 0;
  let count = 0;
  for (let y = 0; y < analysisSize; y += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      total += Math.abs(left[(y * analysisSize + analysisSize - 1) * 3 + channel] - right[(y * analysisSize) * 3 + channel]);
      count += 1;
    }
  }
  return total / count;
}

function horizontalBoundaryMae(top, bottom) {
  let total = 0;
  let count = 0;
  for (let x = 0; x < analysisSize; x += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      total += Math.abs(top[((analysisSize - 1) * analysisSize + x) * 3 + channel] - bottom[x * 3 + channel]);
      count += 1;
    }
  }
  return total / count;
}

const apiKey = process.env.GEMINI_API_KEY;
if (!apiKey) throw new Error("GEMINI_API_KEY is required.");
const ai = new GoogleGenAI({ apiKey });
await mkdir(outputDirectory, { recursive: true });
const grid = await loadGrid();
const byCoordinate = new Map(grid.tiles.map((tile) => [`${tile.row}:${tile.column}`, tile]));
const report = [];

for (const testCase of cases) {
  process.stdout.write(`${testCase.id}\n`);
  const { board, originals } = await createBoard(testCase, byCoordinate);
  const started = Date.now();
  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input: [
      { type: "image", mime_type: "image/png", data: board.toString("base64") },
      {
        type: "text",
        text: `Using the provided 3-by-3 image, replace only the uniform gray center square with ${testCase.prompt}. Keep every surrounding square exactly unchanged. Return the complete 3-by-3 image as one continuous scene with no borders, dividers, scale changes, seams, blur, or collage effect.`,
      },
    ],
    response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1", image_size: "2K" },
  });
  if (!interaction.output_image?.data) throw new Error(`No output for ${testCase.id}.`);
  const output = Buffer.from(interaction.output_image.data, "base64");
  const outputPath = path.join(outputDirectory, `${testCase.id}.png`);
  await sharp(output).png().toFile(outputPath);
  const cells = await splitOutput(output);
  const rawCells = new Map();
  for (const [key, cell] of cells) rawCells.set(key, await rawImage(cell));

  const internalSeams = [];
  for (let row = 0; row < 3; row += 1) {
    internalSeams.push(verticalBoundaryMae(rawCells.get(`${row}:0`), rawCells.get(`${row}:1`)));
    internalSeams.push(verticalBoundaryMae(rawCells.get(`${row}:1`), rawCells.get(`${row}:2`)));
  }
  for (let column = 0; column < 3; column += 1) {
    internalSeams.push(horizontalBoundaryMae(rawCells.get(`0:${column}`), rawCells.get(`1:${column}`)));
    internalSeams.push(horizontalBoundaryMae(rawCells.get(`1:${column}`), rawCells.get(`2:${column}`)));
  }

  const preservation = [];
  for (const [key, original] of originals) preservation.push(pixelMae(await rawImage(original), rawCells.get(key)));
  const result = {
    id: testCase.id,
    seconds: (Date.now() - started) / 1000,
    outputPath,
    meanInternalSeamMae: internalSeams.reduce((sum, value) => sum + value, 0) / internalSeams.length,
    meanNeighborMutationMae: preservation.reduce((sum, value) => sum + value, 0) / preservation.length,
  };
  report.push(result);
  process.stdout.write(`  internal seam ${result.meanInternalSeamMae.toFixed(2)}, neighbor mutation ${result.meanNeighborMutationMae.toFixed(2)}, ${result.seconds.toFixed(1)}s\n`);
}

await writeFile(path.join(outputDirectory, "report.json"), `${JSON.stringify({ generatedAt: new Date().toISOString(), report }, null, 2)}\n`);
