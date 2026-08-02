import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";

const baseUrl = process.env.SEAM_TEST_URL || "http://localhost:3002";
const runName = process.env.SEAM_TEST_RUN || "baseline";
const centersOnly = process.env.SEAM_TEST_MODE === "centers-only";
const candidateCount = Math.max(1, Number.parseInt(process.env.SEAM_TEST_CANDIDATES || "1", 10));
const outputDirectory = path.resolve("work", "seam-tests", runName);
const tileSize = 512;

const allCases = [
  {
    id: "organic-landscape",
    center: { row: 5, column: 5 },
    prompt: "A crisp top-down aerial photograph of a winding cobalt river cutting through pale sand and ochre rock, sharp geological detail, natural sunlight, no border",
    additions: ["a branching stream", "a sandstone ridge", "small green reeds", "a narrow sandbar", "scattered dark rocks", "a shallow turquoise pool", "a dry tributary", "a tiny red canoe"],
  },
  {
    id: "hard-edge-architecture",
    center: { row: 5, column: 15 },
    prompt: "A perfectly front-facing modernist building facade with razor-sharp horizontal concrete bands, continuous black window mullions, white tile modules and strong geometric shadows, architectural photograph, no border",
    additions: ["a cantilevered balcony", "a long ribbon window", "a red door", "a concrete stair", "a deep rectangular shadow", "a row of square windows", "a thin steel handrail", "a projecting white canopy"],
  },
  {
    id: "graphic-pattern",
    center: { row: 5, column: 25 },
    prompt: "A flat high-contrast graphic pattern of precise black curves, cobalt blue stripes and small red circles on warm white paper, crisp vector-like edges, lines continue beyond every side, no frame or margin",
    additions: ["two parallel diagonal lines", "a large black arc", "three red dots", "a blue checker block", "a thin zigzag", "a white circle interrupting a stripe", "a dense line crossing", "a broad cobalt curve"],
  },
  {
    id: "photographic-interior",
    center: { row: 5, column: 35 },
    prompt: "A sharp wide-angle photograph of a calm contemporary library interior with continuous oak shelving, a pale terrazzo floor grid, long ceiling beams and warm directional daylight, exact perspective, no border",
    additions: ["a reading chair", "a tall indoor plant", "a low table", "a brass floor lamp", "a doorway", "a stack of art books", "a long bench", "a dark blue rug"],
  },
];
const requestedCases = new Set((process.env.SEAM_TEST_CASES || "").split(",").filter(Boolean));
const cases = requestedCases.size > 0
  ? allCases.filter((testCase) => requestedCases.has(testCase.id))
  : allCases;

const ring = [
  { row: -1, column: 0 },
  { row: -1, column: 1 },
  { row: 0, column: 1 },
  { row: 1, column: 1 },
  { row: 1, column: 0 },
  { row: 1, column: -1 },
  { row: 0, column: -1 },
  { row: -1, column: -1 },
];

async function postGeneration(row, column, prompt) {
  const started = Date.now();
  const response = await fetch(`${baseUrl}/api/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ row, column, prompt }),
  });
  const result = await response.json();
  if (!response.ok || !result.tile) throw new Error(result.error || `Generation failed (${response.status}).`);
  process.stdout.write(`  ${column + 1},${row + 1} v${result.tile.revision} ${((Date.now() - started) / 1000).toFixed(1)}s\n`);
  return result.tile;
}

async function readGrid() {
  const response = await fetch(`${baseUrl}/api/grid`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Grid request failed (${response.status}).`);
  return response.json();
}

async function readTilePixels(tile) {
  const response = await fetch(new URL(tile.image, baseUrl));
  if (!response.ok) throw new Error(`Tile image failed (${response.status}).`);
  const input = Buffer.from(await response.arrayBuffer());
  const { data, info } = await sharp(input).resize(tileSize, tileSize, { fit: "fill" }).removeAlpha().raw().toBuffer({ resolveWithObject: true });
  return { input, data, info };
}

function pixelMae(a, b, samples) {
  let total = 0;
  for (const [first, second] of samples) {
    for (let channel = 0; channel < 3; channel += 1) total += Math.abs(a[first + channel] - b[second + channel]);
  }
  return total / (samples.length * 3);
}

function verticalSeam(left, right) {
  const boundary = [];
  const leftInterior = [];
  const rightInterior = [];
  for (let y = 0; y < tileSize; y += 1) {
    const row = y * tileSize * 3;
    boundary.push([row + (tileSize - 1) * 3, row]);
    leftInterior.push([row + (tileSize - 2) * 3, row + (tileSize - 1) * 3]);
    rightInterior.push([row, row + 3]);
  }
  const mae = pixelMae(left, right, boundary);
  const local = (pixelMae(left, left, leftInterior) + pixelMae(right, right, rightInterior)) / 2;
  return { mae, gradientRatio: mae / Math.max(local, 1) };
}

function horizontalSeam(top, bottom) {
  const boundary = [];
  const topInterior = [];
  const bottomInterior = [];
  for (let x = 0; x < tileSize; x += 1) {
    const column = x * 3;
    boundary.push([((tileSize - 1) * tileSize * 3) + column, column]);
    topInterior.push([((tileSize - 2) * tileSize * 3) + column, ((tileSize - 1) * tileSize * 3) + column]);
    bottomInterior.push([column, (tileSize * 3) + column]);
  }
  const mae = pixelMae(top, bottom, boundary);
  const local = (pixelMae(top, top, topInterior) + pixelMae(bottom, bottom, bottomInterior)) / 2;
  return { mae, gradientRatio: mae / Math.max(local, 1) };
}

async function analyzeCase(testCase, suffix = "") {
  const grid = await readGrid();
  const byCoordinate = new Map(grid.tiles.map((tile) => [`${tile.row}:${tile.column}`, tile]));
  const images = new Map();
  const composites = [];

  for (let boardRow = 0; boardRow < 3; boardRow += 1) {
    for (let boardColumn = 0; boardColumn < 3; boardColumn += 1) {
      const row = testCase.center.row + boardRow - 1;
      const column = testCase.center.column + boardColumn - 1;
      const tile = byCoordinate.get(`${row}:${column}`);
      if (!tile) throw new Error(`Missing ${testCase.id} tile ${column + 1},${row + 1}.`);
      const loaded = await readTilePixels(tile);
      images.set(`${boardRow}:${boardColumn}`, loaded.data);
      const resized = await sharp(loaded.input).resize(tileSize, tileSize, { fit: "fill" }).png().toBuffer();
      composites.push({ input: resized, left: boardColumn * tileSize, top: boardRow * tileSize });
    }
  }

  const outputPath = path.join(outputDirectory, `${testCase.id}${suffix}.png`);
  await sharp({ create: { width: tileSize * 3, height: tileSize * 3, channels: 3, background: "white" } })
    .composite(composites)
    .png()
    .toFile(outputPath);

  const center = images.get("1:1");
  const seams = {
    north: horizontalSeam(images.get("0:1"), center),
    east: verticalSeam(center, images.get("1:2")),
    south: horizontalSeam(center, images.get("2:1")),
    west: verticalSeam(images.get("1:0"), center),
  };
  const meanMae = Object.values(seams).reduce((sum, seam) => sum + seam.mae, 0) / 4;
  const meanGradientRatio = Object.values(seams).reduce((sum, seam) => sum + seam.gradientRatio, 0) / 4;
  return { id: testCase.id, outputPath, seams, meanMae, meanGradientRatio };
}

await mkdir(outputDirectory, { recursive: true });
const report = [];

for (const testCase of cases) {
  process.stdout.write(`\n${testCase.id}\n`);
  if (!centersOnly) {
    await postGeneration(testCase.center.row, testCase.center.column, testCase.prompt);
    for (let index = 0; index < ring.length; index += 1) {
      const offset = ring[index];
      await postGeneration(
        testCase.center.row + offset.row,
        testCase.center.column + offset.column,
        `${testCase.prompt}. Include ${testCase.additions[index]} naturally in this plot while preserving every continuation from existing neighbors.`,
      );
    }
  }
  const candidates = [];
  for (let candidate = 1; candidate <= candidateCount; candidate += 1) {
    await postGeneration(
      testCase.center.row,
      testCase.center.column,
      `${testCase.prompt}. Reconstruct this center plot so all eight surrounding plots continue through it as one coherent image; include one subtle focal detail and preserve sharp structural continuity.`,
    );
    const result = await analyzeCase(testCase, candidateCount > 1 ? `-candidate-${candidate}` : "");
    candidates.push(result);
    process.stdout.write(`  candidate ${candidate}: seam MAE ${result.meanMae.toFixed(2)}, gradient ratio ${result.meanGradientRatio.toFixed(2)}\n`);
  }
  const best = candidates.reduce((current, candidate) => (
    candidate.meanGradientRatio < current.meanGradientRatio ? candidate : current
  ));
  report.push(candidateCount > 1 ? { id: testCase.id, best, candidates } : best);
}

await writeFile(path.join(outputDirectory, "report.json"), `${JSON.stringify({ runName, generatedAt: new Date().toISOString(), report }, null, 2)}\n`);
process.stdout.write(`\nReport: ${path.join(outputDirectory, "report.json")}\n`);
