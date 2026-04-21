import { jsonRecordToMarkdown } from "./factory/formatters";

const ASCII_TABLE_BORDER_RE = /^\s*\+(?:[-=]+\+)+\s*$/;
const ASCII_TABLE_ROW_RE = /^\s*\|.*\|\s*$/;
const FENCE_RE = /^\s*(```|~~~)/;

const markdownTableCell = (value: unknown): string => {
  const normalized = String(value ?? "")
    .replace(/\r?\n+/g, " <br> ")
    .replace(/\s+/g, " ")
    .trim();
  return normalized ? normalized.replace(/\|/g, "\\|") : "-";
};

const splitAsciiTableRow = (line: string): string[] | undefined => {
  const trimmed = line.trim();
  if (!trimmed.startsWith("|") || !trimmed.endsWith("|")) return undefined;
  return trimmed.slice(1, -1).split("|").map((cell) => cell.trim());
};

const isAsciiTableLine = (line: string): boolean =>
  ASCII_TABLE_BORDER_RE.test(line) || ASCII_TABLE_ROW_RE.test(line);

const normalizeRowWidth = (
  cells: readonly string[],
  width: number,
): string[] => {
  const next = cells.slice(0, width);
  while (next.length < width) next.push("");
  return next;
};

const asciiTableBlockToMarkdown = (lines: readonly string[]): string => {
  const rows = lines
    .map(splitAsciiTableRow)
    .filter((row): row is string[] => Array.isArray(row) && row.length > 0);
  const width = Math.max(0, ...rows.map((row) => row.length));

  if (rows.length < 2 || width < 2) {
    return lines.join("\n");
  }

  const [header, ...bodyRows] = rows.map((row) => normalizeRowWidth(row, width));
  const headerLine = `| ${header.map(markdownTableCell).join(" | ")} |`;
  const dividerLine = `| ${header.map(() => "---").join(" | ")} |`;
  const body = bodyRows.map((row) => `| ${row.map(markdownTableCell).join(" | ")} |`);

  return [headerLine, dividerLine, ...body].join("\n");
};

const normalizeAsciiTables = (raw: string): string => {
  const output: string[] = [];
  let tableBlock: string[] = [];
  let inFence = false;

  const flushTableBlock = () => {
    if (tableBlock.length === 0) return;
    output.push(asciiTableBlockToMarkdown(tableBlock));
    tableBlock = [];
  };

  for (const line of raw.replace(/\r/g, "").split("\n")) {
    if (FENCE_RE.test(line)) {
      flushTableBlock();
      inFence = !inFence;
      output.push(line);
      continue;
    }

    if (!inFence && isAsciiTableLine(line)) {
      tableBlock.push(line);
      continue;
    }

    flushTableBlock();
    output.push(line);
  }

  flushTableBlock();
  return output.join("\n").trim();
};

export const recordsToMarkdownTable = (
  records: ReadonlyArray<Record<string, unknown>>,
): string | undefined => {
  if (records.length === 0) return undefined;

  const columns: string[] = [];
  for (const record of records) {
    for (const key of Object.keys(record)) {
      if (!columns.includes(key)) columns.push(key);
    }
  }
  if (columns.length === 0) return undefined;

  return [
    `| ${columns.map(markdownTableCell).join(" | ")} |`,
    `| ${columns.map(() => "---").join(" | ")} |`,
    ...records.map((record) =>
      `| ${columns.map((key) => markdownTableCell(record[key])).join(" | ")} |`
    ),
  ].join("\n");
};

const tryParseJson = (value: string): unknown | undefined => {
  try {
    return JSON.parse(value) as unknown;
  } catch {
    return undefined;
  }
};

const asRecord = (value: unknown): Record<string, unknown> | undefined =>
  value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined;

const asRecordArray = (
  value: unknown,
): ReadonlyArray<Record<string, unknown>> | undefined =>
  Array.isArray(value) && value.every((entry) => asRecord(entry))
    ? value as ReadonlyArray<Record<string, unknown>>
    : undefined;

/**
 * Final answers can come from models, tool output, or delegated Receipt runs.
 * This boundary keeps chat rendering consistent without teaching every caller
 * how to repair common machine-output shapes such as AWS CLI ASCII tables.
 */
export const normalizeFinalAnswerForChat = (raw: string): string => {
  const trimmed = raw.trim();
  if (!trimmed) return "";

  const parsedJson = tryParseJson(trimmed);
  const jsonRows = asRecordArray(parsedJson);
  if (jsonRows) {
    const table = recordsToMarkdownTable(jsonRows);
    if (table?.trim()) return table;
  }

  const jsonRecord = asRecord(parsedJson);
  const jsonMarkdown = jsonRecord ? jsonRecordToMarkdown(jsonRecord) : undefined;
  if (jsonMarkdown?.trim()) {
    return normalizeAsciiTables(jsonMarkdown);
  }

  return normalizeAsciiTables(trimmed);
};
