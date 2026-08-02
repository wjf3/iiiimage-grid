import "server-only";

import { GoogleGenAI } from "@google/genai";
import sharp, { type OverlayOptions } from "sharp";
import { GRID_COLUMNS, GRID_ROWS, NEIGHBOR_OFFSETS } from "./constants";
import { getTilesAt, readTileImage, saveTile, type StoredTile } from "./grid-store";

const BOARD_SIZE = 1024;
const THIRD_EDGES = [0, 341, 683, 1024] as const;
const ANCHOR_SIZE = 96;
const EDGE_GUIDE_SIZE = 24;
const COLLAR_TILE_SIZE = 1024;
const COLLAR_SIZE = 256;
const COLLAR_BOARD_SIZE = COLLAR_TILE_SIZE + COLLAR_SIZE * 2;

type Neighbor = {
  key: (typeof NEIGHBOR_OFFSETS)[number]["key"];
  boardRow: number;
  boardColumn: number;
  tile: StoredTile;
};

function publicGenerationError(caught: unknown) {
  const message = caught instanceof Error ? caught.message : "Image generation failed.";
  const normalized = message.toLowerCase();
  if (normalized.includes("quota") || normalized.includes("rate limit") || normalized.includes("resource exhausted")) {
    return "The image service is busy. Try again in a moment.";
  }
  if (normalized.includes("safety") || normalized.includes("blocked") || normalized.includes("policy")) {
    return "That prompt was blocked by the image service. Try a different description.";
  }
  return message;
}

async function collectNeighbors(row: number, column: number) {
  const validOffsets = NEIGHBOR_OFFSETS.filter(({ row: rowOffset, column: columnOffset }) => {
    const candidateRow = row + rowOffset;
    const candidateColumn = column + columnOffset;
    return candidateRow >= 0 && candidateRow < GRID_ROWS && candidateColumn >= 0 && candidateColumn < GRID_COLUMNS;
  });
  const stored = await getTilesAt(validOffsets.map((offset) => ({
    row: row + offset.row,
    column: column + offset.column,
  })));

  return validOffsets.flatMap((offset, index): Neighbor[] => {
    const tile = stored[index]?.tile;
    if (!tile) return [];
    return [{
      key: offset.key,
      boardRow: offset.row + 1,
      boardColumn: offset.column + 1,
      tile,
    }];
  });
}

async function createContextBoard(neighbors: Neighbor[]) {
  const composites: OverlayOptions[] = [];

  for (const neighbor of neighbors) {
    const left = THIRD_EDGES[neighbor.boardColumn];
    const top = THIRD_EDGES[neighbor.boardRow];
    const width = THIRD_EDGES[neighbor.boardColumn + 1] - left;
    const height = THIRD_EDGES[neighbor.boardRow + 1] - top;
    const source = await readTileImage(neighbor.tile);
    const input = await sharp(source).resize(width, height, { fit: "fill" }).png().toBuffer();
    composites.push({ input, left, top });
  }

  const centerWidth = THIRD_EDGES[2] - THIRD_EDGES[1];
  const centerHeight = THIRD_EDGES[2] - THIRD_EDGES[1];
  const centerBlank = await sharp({
    create: { width: centerWidth, height: centerHeight, channels: 3, background: "#d7d7d2" },
  }).png().toBuffer();
  composites.push({ input: centerBlank, left: THIRD_EDGES[1], top: THIRD_EDGES[1] });

  return sharp({
    create: { width: BOARD_SIZE, height: BOARD_SIZE, channels: 3, background: "#f7f7f4" },
  }).composite(composites).png().toBuffer();
}

async function createConstraintTile(neighbors: Neighbor[]) {
  const composites: OverlayOptions[] = [];

  for (const neighbor of neighbors) {
    const source = await readTileImage(neighbor.tile);
    const resized = await sharp(source).resize(BOARD_SIZE, BOARD_SIZE, { fit: "fill" }).png().toBuffer();
    let region: { left: number; top: number; width: number; height: number };
    let destination: { left: number; top: number };
    let flipVertical = false;
    let flipHorizontal = false;

    switch (neighbor.key) {
      case "north":
        region = { left: 0, top: BOARD_SIZE - ANCHOR_SIZE, width: BOARD_SIZE, height: ANCHOR_SIZE };
        destination = { left: 0, top: 0 };
        flipVertical = true;
        break;
      case "south":
        region = { left: 0, top: 0, width: BOARD_SIZE, height: ANCHOR_SIZE };
        destination = { left: 0, top: BOARD_SIZE - ANCHOR_SIZE };
        flipVertical = true;
        break;
      case "west":
        region = { left: BOARD_SIZE - ANCHOR_SIZE, top: 0, width: ANCHOR_SIZE, height: BOARD_SIZE };
        destination = { left: 0, top: 0 };
        flipHorizontal = true;
        break;
      case "east":
        region = { left: 0, top: 0, width: ANCHOR_SIZE, height: BOARD_SIZE };
        destination = { left: BOARD_SIZE - ANCHOR_SIZE, top: 0 };
        flipHorizontal = true;
        break;
      case "northwest":
        region = { left: BOARD_SIZE - ANCHOR_SIZE, top: BOARD_SIZE - ANCHOR_SIZE, width: ANCHOR_SIZE, height: ANCHOR_SIZE };
        destination = { left: 0, top: 0 };
        flipVertical = true;
        flipHorizontal = true;
        break;
      case "northeast":
        region = { left: 0, top: BOARD_SIZE - ANCHOR_SIZE, width: ANCHOR_SIZE, height: ANCHOR_SIZE };
        destination = { left: BOARD_SIZE - ANCHOR_SIZE, top: 0 };
        flipVertical = true;
        flipHorizontal = true;
        break;
      case "southwest":
        region = { left: BOARD_SIZE - ANCHOR_SIZE, top: 0, width: ANCHOR_SIZE, height: ANCHOR_SIZE };
        destination = { left: 0, top: BOARD_SIZE - ANCHOR_SIZE };
        flipVertical = true;
        flipHorizontal = true;
        break;
      case "southeast":
        region = { left: 0, top: 0, width: ANCHOR_SIZE, height: ANCHOR_SIZE };
        destination = { left: BOARD_SIZE - ANCHOR_SIZE, top: BOARD_SIZE - ANCHOR_SIZE };
        flipVertical = true;
        flipHorizontal = true;
        break;
    }

    let piece = sharp(resized).extract(region);
    if (flipVertical) piece = piece.flip();
    if (flipHorizontal) piece = piece.flop();
    composites.push({ input: await piece.png().toBuffer(), ...destination });
  }

  return sharp({
    create: { width: BOARD_SIZE, height: BOARD_SIZE, channels: 3, background: "#d7d7d2" },
  }).composite(composites).png().toBuffer();
}

async function createEdgeGuideTile(neighbors: Neighbor[]) {
  const composites: OverlayOptions[] = [];

  for (const neighbor of neighbors) {
    if (!["north", "east", "south", "west"].includes(neighbor.key)) continue;
    const source = await readTileImage(neighbor.tile);
    const resized = await sharp(source).resize(BOARD_SIZE, BOARD_SIZE, { fit: "fill" }).png().toBuffer();
    let region: { left: number; top: number; width: number; height: number };
    let width: number;
    let height: number;
    let left: number;
    let top: number;

    switch (neighbor.key) {
      case "north":
        region = { left: 0, top: BOARD_SIZE - 1, width: BOARD_SIZE, height: 1 };
        width = BOARD_SIZE;
        height = EDGE_GUIDE_SIZE;
        left = 0;
        top = 0;
        break;
      case "south":
        region = { left: 0, top: 0, width: BOARD_SIZE, height: 1 };
        width = BOARD_SIZE;
        height = EDGE_GUIDE_SIZE;
        left = 0;
        top = BOARD_SIZE - EDGE_GUIDE_SIZE;
        break;
      case "west":
        region = { left: BOARD_SIZE - 1, top: 0, width: 1, height: BOARD_SIZE };
        width = EDGE_GUIDE_SIZE;
        height = BOARD_SIZE;
        left = 0;
        top = 0;
        break;
      case "east":
        region = { left: 0, top: 0, width: 1, height: BOARD_SIZE };
        width = EDGE_GUIDE_SIZE;
        height = BOARD_SIZE;
        left = BOARD_SIZE - EDGE_GUIDE_SIZE;
        top = 0;
        break;
      default:
        continue;
    }

    const guide = await sharp(resized)
      .extract(region)
      .resize(width, height, { fit: "fill", kernel: "nearest" })
      .png()
      .toBuffer();
    composites.push({ input: guide, left, top });
  }

  return sharp({
    create: { width: BOARD_SIZE, height: BOARD_SIZE, channels: 3, background: "#d7d7d2" },
  }).composite(composites).png().toBuffer();
}

async function createCollarBoard(neighbors: Neighbor[]) {
  const composites: OverlayOptions[] = [];

  for (const neighbor of neighbors) {
    const source = await readTileImage(neighbor.tile);
    const resized = await sharp(source).resize(COLLAR_TILE_SIZE, COLLAR_TILE_SIZE, { fit: "fill" }).png().toBuffer();
    let region: { left: number; top: number; width: number; height: number };
    let left: number;
    let top: number;

    switch (neighbor.key) {
      case "north":
        region = { left: 0, top: COLLAR_TILE_SIZE - COLLAR_SIZE, width: COLLAR_TILE_SIZE, height: COLLAR_SIZE };
        left = COLLAR_SIZE;
        top = 0;
        break;
      case "south":
        region = { left: 0, top: 0, width: COLLAR_TILE_SIZE, height: COLLAR_SIZE };
        left = COLLAR_SIZE;
        top = COLLAR_SIZE + COLLAR_TILE_SIZE;
        break;
      case "west":
        region = { left: COLLAR_TILE_SIZE - COLLAR_SIZE, top: 0, width: COLLAR_SIZE, height: COLLAR_TILE_SIZE };
        left = 0;
        top = COLLAR_SIZE;
        break;
      case "east":
        region = { left: 0, top: 0, width: COLLAR_SIZE, height: COLLAR_TILE_SIZE };
        left = COLLAR_SIZE + COLLAR_TILE_SIZE;
        top = COLLAR_SIZE;
        break;
      case "northwest":
        region = { left: COLLAR_TILE_SIZE - COLLAR_SIZE, top: COLLAR_TILE_SIZE - COLLAR_SIZE, width: COLLAR_SIZE, height: COLLAR_SIZE };
        left = 0;
        top = 0;
        break;
      case "northeast":
        region = { left: 0, top: COLLAR_TILE_SIZE - COLLAR_SIZE, width: COLLAR_SIZE, height: COLLAR_SIZE };
        left = COLLAR_SIZE + COLLAR_TILE_SIZE;
        top = 0;
        break;
      case "southwest":
        region = { left: COLLAR_TILE_SIZE - COLLAR_SIZE, top: 0, width: COLLAR_SIZE, height: COLLAR_SIZE };
        left = 0;
        top = COLLAR_SIZE + COLLAR_TILE_SIZE;
        break;
      case "southeast":
        region = { left: 0, top: 0, width: COLLAR_SIZE, height: COLLAR_SIZE };
        left = COLLAR_SIZE + COLLAR_TILE_SIZE;
        top = COLLAR_SIZE + COLLAR_TILE_SIZE;
        break;
    }

    composites.push({ input: await sharp(resized).extract(region).png().toBuffer(), left, top });
  }

  const blank = await sharp({
    create: { width: COLLAR_TILE_SIZE, height: COLLAR_TILE_SIZE, channels: 3, background: "#d7d7d2" },
  }).png().toBuffer();
  composites.push({ input: blank, left: COLLAR_SIZE, top: COLLAR_SIZE });

  return sharp({
    create: { width: COLLAR_BOARD_SIZE, height: COLLAR_BOARD_SIZE, channels: 3, background: "#f7f7f4" },
  }).composite(composites).png().toBuffer();
}

async function cropCollarCenter(output: Buffer) {
  const metadata = await sharp(output).metadata();
  if (!metadata.width || !metadata.height) throw new Error("Gemini returned an unreadable image.");
  const left = Math.round((metadata.width * COLLAR_SIZE) / COLLAR_BOARD_SIZE);
  const top = Math.round((metadata.height * COLLAR_SIZE) / COLLAR_BOARD_SIZE);
  const right = Math.round((metadata.width * (COLLAR_SIZE + COLLAR_TILE_SIZE)) / COLLAR_BOARD_SIZE);
  const bottom = Math.round((metadata.height * (COLLAR_SIZE + COLLAR_TILE_SIZE)) / COLLAR_BOARD_SIZE);
  return sharp(output)
    .extract({ left, top, width: right - left, height: bottom - top })
    .webp({ lossless: true })
    .toBuffer();
}

async function cropCenterTile(generatedBoard: Buffer) {
  const image = sharp(generatedBoard);
  const metadata = await image.metadata();
  if (!metadata.width || !metadata.height) throw new Error("Gemini returned an unreadable image.");
  const left = Math.floor(metadata.width / 3);
  const top = Math.floor(metadata.height / 3);
  const right = Math.floor((metadata.width * 2) / 3);
  const bottom = Math.floor((metadata.height * 2) / 3);

  return image
    .extract({ left, top, width: right - left, height: bottom - top })
    .webp({ lossless: true })
    .toBuffer();
}

async function generateStandalone(ai: GoogleGenAI, prompt: string) {
  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input: [{
      type: "text",
      text: [
        "Generate a single square image for the first plot of a larger continuous image canvas.",
        "Make it sharp and detailed, with natural visual material that can continue beyond every edge.",
        "Do not add a frame, border, vignette, fade, or blank margin.",
        `User prompt: ${prompt}`,
      ].join(" "),
    }],
    response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1", image_size: "1K" },
  });
  if (!interaction.output_image?.data) throw new Error("Gemini returned no image data.");
  return sharp(Buffer.from(interaction.output_image.data, "base64"))
    .resize(512, 512, { fit: "fill" })
    .webp({ lossless: true })
    .toBuffer();
}

async function generateFromBoard(ai: GoogleGenAI, prompt: string, neighbors: Neighbor[]) {
  const contextBoard = await createContextBoard(neighbors);
  const available = neighbors.map((neighbor) => neighbor.key).join(", ");
  const concisePrompt = [
    "Using the provided 3-by-3 image, replace only the uniform gray center square with the missing part of the image.",
    "Keep all eight surrounding squares exactly unchanged in content, crop, scale, camera, perspective, lighting, and color.",
    "The result must read as one continuous image, not nine related images.",
    "Every line, object, surface, pattern, and perspective ray touching the gray square must continue through it at exactly the same boundary coordinate, including all four corners.",
    "Do not add or preserve borders, seams, blur, feathering, fading, frames, or dividers.",
    `Inside the missing center area, incorporate this request: ${prompt}`,
  ].join(" ");
  const detailedPrompt = [
    "Edit the supplied square 3-by-3 spatial image board.",
    "The flat gray center square is the only editable plot; fill it while treating every surrounding plot as fixed, read-only context in its exact compass position.",
    `Existing neighbors are: ${available}.`,
    "Return the complete square 3-by-3 board in exactly the same layout, camera, scale, perspective, lighting, and visual coordinate system.",
    "The center must not look like a separate image, inset, collage, zoom level, or restarted scene.",
    "Continue every object, contour, line, surface, pattern, texture, perspective ray, light source, shadow, and color relationship through the exact coordinate where it touches each center boundary.",
    "At every corner reconcile both adjacent sides with the diagonal plot.",
    "Transitions must be sharp and structurally continuous. Do not blur, feather, smear, fade, average, soften, frame, border, mirror, repeat, or hide a boundary.",
    "Do not place grid lines or dividers into the artwork.",
    `User prompt for the center plot: ${prompt}`,
  ].join(" ");
  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input: [
      { type: "image", mime_type: "image/png", data: contextBoard.toString("base64") },
      {
        type: "text",
        text: process.env.IIIIMAGE_CONTEXT_STRATEGY === "board-concise" ? concisePrompt : detailedPrompt,
      },
    ],
    response_format: {
      type: "image",
      mime_type: "image/jpeg",
      aspect_ratio: "1:1",
      image_size: process.env.IIIIMAGE_BOARD_RESOLUTION === "2K" ? "2K" : "1K",
    },
  });
  if (!interaction.output_image?.data) throw new Error("Gemini returned no image data.");
  return cropCenterTile(Buffer.from(interaction.output_image.data, "base64"));
}

async function generateFromEdgeGuides(ai: GoogleGenAI, prompt: string, neighbors: Neighbor[]) {
  const contextBoard = await createContextBoard(neighbors);
  const constraintTile = await createEdgeGuideTile(neighbors);
  const available = neighbors.map((neighbor) => neighbor.key).join(", ");
  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input: [
      { type: "image", mime_type: "image/png", data: constraintTile.toString("base64") },
      { type: "image", mime_type: "image/png", data: contextBoard.toString("base64") },
      {
        type: "text",
        text: [
          "Generate one square target plot using the two supplied reference images.",
          "The first image is an edge-coordinate guide for the target. Each narrow perimeter band is a constant extrusion of the exact outermost pixel row or column of the corresponding neighbor; the gray interior is the area to invent.",
          "The second image is a complete 3-by-3 spatial map: the flat gray center is the target and every surrounding image is fixed context in its exact compass position.",
          `Existing neighbors are: ${available}.`,
          "Return only the finished square target plot, not the 3-by-3 map.",
          "Keep the first image's outermost pixel rows and columns visually unchanged. Interpret each narrow band only as a map of the exact colors and crossing coordinates at the boundary, then immediately continue the real structures shown in the spatial map into the interior. Do not render the guide as a visible stripe.",
          "Follow the user's prompt while continuing every visible object, contour, line, surface, pattern, texture, perspective, light source, shadow, and color relationship through the correct shared edge.",
          "At each corner, reconcile both adjacent sides with the corresponding diagonal image so the scene is structurally continuous in all eight directions.",
          "Transitions must be sharp and naturally drawn as part of the scene. Do not blur, feather, smear, fade, average, soften, frame, border, mirror, repeat, or hide any boundary.",
          "Do not place grid lines or dividers into the artwork.",
          `User prompt for the center plot: ${prompt}`,
        ].join(" "),
      },
    ],
    response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1", image_size: "1K" },
  });
  if (!interaction.output_image?.data) throw new Error("Gemini returned no image data.");
  return sharp(Buffer.from(interaction.output_image.data, "base64"))
    .webp({ lossless: true })
    .toBuffer();
}

async function generateFromMultiReference(ai: GoogleGenAI, prompt: string, neighbors: Neighbor[]) {
  const contextBoard = await createContextBoard(neighbors);
  const input: Array<
    | { type: "image"; mime_type: string; data: string }
    | { type: "text"; text: string }
  > = [
    { type: "image", mime_type: "image/png", data: contextBoard.toString("base64") },
    {
      type: "text",
      text: "The first image is only a spatial position map. The following labeled images are the full-resolution plots immediately outside the target square.",
    },
  ];

  for (const neighbor of neighbors) {
    input.push(
      { type: "text", text: `${neighbor.key.toUpperCase()} NEIGHBOR — this image sits directly ${neighbor.key} of the new target plot.` },
      { type: "image", mime_type: "image/webp", data: (await readTileImage(neighbor.tile)).toString("base64") },
    );
  }

  input.push({
    type: "text",
    text: [
      "Generate only one square image: the missing target plot at the center of these neighbors.",
      "Do not make a collage, contact sheet, inset, border, frame, miniature, or image containing the references.",
      "The references exist outside the output canvas. Continue their exact camera, scale, perspective, lighting, and structures through the corresponding target edges and corners at the same coordinates.",
      "Every object, line, pattern, surface, and perspective ray touching a neighbor boundary must enter and continue naturally through this new square.",
      "Keep transitions sharp. Do not blur, feather, fade, mirror, repeat, or hide edges.",
      `Inside the target plot, incorporate this request: ${prompt}`,
    ].join(" "),
  });

  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input,
    response_format: { type: "image", mime_type: "image/jpeg", aspect_ratio: "1:1", image_size: "1K" },
  });
  if (!interaction.output_image?.data) throw new Error("Gemini returned no image data.");
  return sharp(Buffer.from(interaction.output_image.data, "base64"))
    .webp({ lossless: true })
    .toBuffer();
}

async function generateFromCollar(ai: GoogleGenAI, prompt: string, neighbors: Neighbor[]) {
  const collar = await createCollarBoard(neighbors);
  const interaction = await ai.interactions.create({
    model: "gemini-3.1-flash-image",
    input: [
      { type: "image", mime_type: "image/png", data: collar.toString("base64") },
      {
        type: "text",
        text: [
          "Using the provided image, replace only the large uniform gray center square with the missing part of one continuous image.",
          "The surrounding collar contains the real inward edges and corners of all available neighboring images at exactly the same scale and position as the target.",
          "Keep the entire surrounding collar exactly unchanged.",
          "Continue every object, line, contour, surface, texture, pattern, perspective ray, light, and shadow from the collar directly through the gray center at the exact coordinate where it touches.",
          "The center must use the same camera, scale, perspective, lighting, and visual coordinate system. It must not look like an inset, collage, separate image, zoom, or restart.",
          "Do not add borders, seams, blur, feathering, fading, frames, dividers, mirrored content, or repeated edge bands.",
          `Inside the center, incorporate this request: ${prompt}`,
          "Return the complete square image including the unchanged collar.",
        ].join(" "),
      },
    ],
    response_format: {
      type: "image",
      mime_type: "image/jpeg",
      aspect_ratio: "1:1",
      image_size: process.env.IIIIMAGE_COLLAR_RESOLUTION === "2K" ? "2K" : "1K",
    },
  });
  if (!interaction.output_image?.data) throw new Error("Gemini returned no image data.");
  return cropCollarCenter(Buffer.from(interaction.output_image.data, "base64"));
}

async function generateFromNeighbors(ai: GoogleGenAI, prompt: string, neighbors: Neighbor[]) {
  // The same-scale collar was the most reliable strategy in the seam suite and
  // is the production default. The other strategies remain available only for
  // repeatable comparison runs.
  if (process.env.IIIIMAGE_CONTEXT_STRATEGY === "edge-guides") {
    return generateFromEdgeGuides(ai, prompt, neighbors);
  }
  if (process.env.IIIIMAGE_CONTEXT_STRATEGY === "multi-reference") {
    return generateFromMultiReference(ai, prompt, neighbors);
  }
  if (process.env.IIIIMAGE_CONTEXT_STRATEGY === "board" || process.env.IIIIMAGE_CONTEXT_STRATEGY === "board-concise") {
    return generateFromBoard(ai, prompt, neighbors);
  }
  return generateFromCollar(ai, prompt, neighbors);
}

export async function generateTile(input: { row: number; column: number; prompt: string; apiKey: string }) {
  try {
    const ai = new GoogleGenAI({ apiKey: input.apiKey });
    const neighbors = await collectNeighbors(input.row, input.column);
    const image = neighbors.length === 0
      ? await generateStandalone(ai, input.prompt)
      : await generateFromNeighbors(ai, input.prompt, neighbors);
    return await saveTile({ row: input.row, column: input.column, prompt: input.prompt, image });
  } catch (caught) {
    throw new Error(publicGenerationError(caught));
  }
}
