export const GRID_COLUMNS = 40;
export const GRID_ROWS = 25;
export const PLOT_SIZE = 100;
export const GRID_LINE = 1;

export const NEIGHBOR_OFFSETS = [
  { key: "northwest", row: -1, column: -1 },
  { key: "north", row: -1, column: 0 },
  { key: "northeast", row: -1, column: 1 },
  { key: "west", row: 0, column: -1 },
  { key: "east", row: 0, column: 1 },
  { key: "southwest", row: 1, column: -1 },
  { key: "south", row: 1, column: 0 },
  { key: "southeast", row: 1, column: 1 },
] as const;
