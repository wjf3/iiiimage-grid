import { GRID_COLUMNS, GRID_ROWS } from "@/lib/constants";
import { listTiles } from "@/lib/grid-store";
import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  return NextResponse.json(
    { columns: GRID_COLUMNS, rows: GRID_ROWS, tiles: await listTiles() },
    { headers: { "Cache-Control": "no-store" } },
  );
}
