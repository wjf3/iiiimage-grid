import { GRID_COLUMNS, GRID_ROWS } from "@/lib/constants";
import { generateTile } from "@/lib/generate-tile";
import { withGenerationLock } from "@/lib/generation-lock";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(request: Request) {
  try {
    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey) {
      return NextResponse.json({ error: "Add GEMINI_API_KEY to .env.local, then restart the app." }, { status: 500 });
    }

    const body = (await request.json()) as { row?: unknown; column?: unknown; prompt?: unknown };
    const row = typeof body.row === "number" ? Math.floor(body.row) : -1;
    const column = typeof body.column === "number" ? Math.floor(body.column) : -1;
    const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 4000) : "";
    if (row < 0 || row >= GRID_ROWS || column < 0 || column >= GRID_COLUMNS) {
      return NextResponse.json({ error: "That plot is outside the canvas." }, { status: 400 });
    }
    if (!prompt) return NextResponse.json({ error: "Write a prompt for this plot." }, { status: 400 });

    const tile = await withGenerationLock(() => generateTile({ row, column, prompt, apiKey }));
    return NextResponse.json({ tile });
  } catch (caught) {
    const message = caught instanceof Error ? caught.message : "The plot could not be generated.";
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
