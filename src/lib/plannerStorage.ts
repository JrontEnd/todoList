import crypto from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  applyPlannerOperation,
  createEmptyPlannerData,
  validatePlannerData,
  type PlannerOperation,
} from "./plannerOps";
import type { PlannerData } from "./types";

export interface PlannerEnvelope {
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  checksum: string;
  data: PlannerData;
}

export interface ReadStoreResult {
  envelope: PlannerEnvelope;
  filePath: string;
  backupCount: number;
  snapshotCount: number;
  backgroundsRevision: number;
  subtaskDetailsRevision: number;
  recoveredFromBackup?: string;
}

interface LineBackgroundsEnvelope {
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  backgrounds: Record<string, string>;
}

interface SubtaskDetailsEnvelope {
  schemaVersion: 1;
  revision: number;
  updatedAt: string;
  details: Record<string, string>;
}

export interface BackupEntry {
  name: string;
  kind: "rolling" | "snapshot";
  size: number;
  mtimeMs: number;
}

export class CorruptedStoreError extends Error {
  readonly code = "STORE_CORRUPTED";
  readonly quarantinePath?: string;

  constructor(message: string, quarantinePath?: string) {
    super(message);
    this.name = "CorruptedStoreError";
    this.quarantinePath = quarantinePath;
  }
}

const MAX_ROLLING_BACKUPS = 50;
const LOCK_TIMEOUT_MS = 5000;
const STALE_LOCK_DEAD_PID_MS = 15_000;
const STALE_LOCK_FORCE_MS = 60_000;

export function expandHome(filePath: string): string {
  if (filePath === "~") return os.homedir();
  if (filePath.startsWith("~/")) {
    return path.join(os.homedir(), filePath.slice(2));
  }
  return filePath;
}

export function getDefaultDataFilePath(): string {
  const fromEnv = process.env.TODOLIST_DATA_FILE?.trim();
  if (fromEnv) return path.resolve(expandHome(fromEnv));
  const xdg = process.env.XDG_DATA_HOME?.trim();
  const baseDir = xdg ? expandHome(xdg) : path.join(os.homedir(), ".local", "share");
  return path.join(baseDir, "todolist-planner", "planner.json");
}

function storePaths(filePath: string) {
  const resolved = path.resolve(expandHome(filePath));
  const dir = path.dirname(resolved);
  return {
    dir,
    mainPath: resolved,
    lastGoodPath: path.join(dir, "last-good.json"),
    lineBackgroundsPath: path.join(dir, "line-backgrounds.json"),
    lineBackgroundsLastGoodPath: path.join(dir, "line-backgrounds.last-good.json"),
    lineBackgroundsBackupsDir: path.join(dir, "backups", "line-backgrounds"),
    subtaskDetailsPath: path.join(dir, "subtask-details.json"),
    subtaskDetailsLastGoodPath: path.join(dir, "subtask-details.last-good.json"),
    subtaskDetailsBackupsDir: path.join(dir, "backups", "subtask-details"),
    subtaskDetailsSnapshotsDir: path.join(
      dir,
      "backups",
      "subtask-details",
      "snapshots",
    ),
    lockPath: path.join(dir, ".planner.lock"),
    backupsDir: path.join(dir, "backups"),
    snapshotsDir: path.join(dir, "backups", "snapshots"),
    corruptedDir: path.join(dir, "corrupted"),
  };
}

function emptyLineBackgroundsEnvelope(): LineBackgroundsEnvelope {
  return { schemaVersion: 1, revision: 0, updatedAt: "", backgrounds: {} };
}

function emptySubtaskDetailsEnvelope(): SubtaskDetailsEnvelope {
  return { schemaVersion: 1, revision: 0, updatedAt: "", details: {} };
}

function normalizeStringMap(raw: Record<string, unknown>): Record<string, string> {
  const entries: Array<[string, string]> = [];
  for (const [k, v] of Object.entries(raw)) {
    if (k.trim() && typeof v === "string") {
      const trimmed = v.trim();
      if (trimmed) entries.push([k, trimmed]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function parseLineBackgroundsText(raw: string): LineBackgroundsEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.schemaVersion !== 1) return null;
    if (
      typeof obj.revision !== "number" ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      return null;
    }
    if (typeof obj.updatedAt !== "string") return null;
    if (
      !obj.backgrounds ||
      typeof obj.backgrounds !== "object" ||
      Array.isArray(obj.backgrounds)
    ) {
      return null;
    }
    return {
      schemaVersion: 1,
      revision: obj.revision,
      updatedAt: obj.updatedAt,
      backgrounds: normalizeStringMap(obj.backgrounds as Record<string, unknown>),
    };
  } catch {
    return null;
  }
}

function parseSubtaskDetailsText(raw: string): SubtaskDetailsEnvelope | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const obj = parsed as Record<string, unknown>;
    if (obj.schemaVersion !== 1) return null;
    if (
      typeof obj.revision !== "number" ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      return null;
    }
    if (typeof obj.updatedAt !== "string") return null;
    if (
      !obj.details ||
      typeof obj.details !== "object" ||
      Array.isArray(obj.details)
    ) {
      return null;
    }
    return {
      schemaVersion: 1,
      revision: obj.revision,
      updatedAt: obj.updatedAt,
      details: normalizeStringMap(obj.details as Record<string, unknown>),
    };
  } catch {
    return null;
  }
}

async function readLineBackgroundsUnlocked(
  filePath: string,
): Promise<LineBackgroundsEnvelope> {
  const { lineBackgroundsPath, lineBackgroundsLastGoodPath } = storePaths(filePath);
  for (const candidate of [lineBackgroundsPath, lineBackgroundsLastGoodPath]) {
    const raw = await fs.readFile(candidate, "utf8").catch(() => null);
    if (raw === null) continue;
    const parsed = parseLineBackgroundsText(raw);
    if (parsed) return parsed;
  }
  return emptyLineBackgroundsEnvelope();
}

async function readSubtaskDetailsUnlocked(
  filePath: string,
): Promise<SubtaskDetailsEnvelope> {
  const { subtaskDetailsPath, subtaskDetailsLastGoodPath } = storePaths(filePath);
  for (const candidate of [subtaskDetailsPath, subtaskDetailsLastGoodPath]) {
    const raw = await fs.readFile(candidate, "utf8").catch(() => null);
    if (raw === null) continue;
    const parsed = parseSubtaskDetailsText(raw);
    if (parsed) return parsed;
  }
  return emptySubtaskDetailsEnvelope();
}

/**
 * 主 planner.json 与 Orca 插件共享并严格校验 SHA-256；
 * 写入主文件时仅保留基础字段（不含 line.background 与 subtask.detail），
 * 避免旧版/未改动的 Orca 插件校验失败或丢弃侧车扩展字段。
 */
function stripSidecarFieldsForMainStore(data: PlannerData): PlannerData {
  return {
    version: 1,
    lines: data.lines.map((l) => ({
      id: l.id,
      name: l.name,
      color: l.color,
      lead: l.lead,
    })),
    tasks: data.tasks.map((t) => ({
      id: t.id,
      lineId: t.lineId,
      title: t.title,
      owner: t.owner,
      start: t.start,
      end: t.end,
      subtasks: t.subtasks.map((s) => ({
        id: s.id,
        title: s.title,
        done: s.done,
      })),
      manualStatus: t.manualStatus,
    })),
  };
}

function hydrateSidecarFields(
  data: PlannerData,
  backgrounds: Record<string, string>,
  subtaskDetails: Record<string, string>,
): PlannerData {
  return {
    version: 1,
    lines: data.lines.map((l) => {
      const bg = l.background?.trim() || backgrounds[l.id]?.trim() || "";
      return bg
        ? { id: l.id, name: l.name, color: l.color, lead: l.lead, background: bg }
        : { id: l.id, name: l.name, color: l.color, lead: l.lead };
    }),
    tasks: data.tasks.map((t) => ({
      ...t,
      subtasks: t.subtasks.map((s) => {
        const detail =
          s.detail?.trim() || subtaskDetails[`${t.id}:${s.id}`]?.trim() || "";
        return detail
          ? { id: s.id, title: s.title, done: s.done, detail }
          : { id: s.id, title: s.title, done: s.done };
      }),
    })),
  };
}

function extractLineBackgrounds(data: PlannerData): Record<string, string> {
  const entries: Array<[string, string]> = [];
  for (const l of data.lines) {
    const bg = l.background?.trim() ?? "";
    if (bg) entries.push([l.id, bg]);
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function extractSubtaskDetails(data: PlannerData): Record<string, string> {
  const entries: Array<[string, string]> = [];
  for (const t of data.tasks) {
    for (const s of t.subtasks) {
      const detail = s.detail?.trim() ?? "";
      if (detail) entries.push([`${t.id}:${s.id}`, detail]);
    }
  }
  entries.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return Object.fromEntries(entries);
}

function areStringMapsEqual(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function hydrateEnvelope(
  envelope: PlannerEnvelope,
  backgrounds: Record<string, string>,
  subtaskDetails: Record<string, string>,
): PlannerEnvelope {
  const hydrated = hydrateSidecarFields(envelope.data, backgrounds, subtaskDetails);
  return {
    ...envelope,
    checksum: computeChecksum(hydrated),
    data: hydrated,
  };
}

export function computeChecksum(data: PlannerData): string {
  return crypto.createHash("sha256").update(JSON.stringify(data), "utf8").digest("hex");
}

function buildEnvelope(data: PlannerData, revision: number, updatedAt: string): PlannerEnvelope {
  return {
    schemaVersion: 1,
    revision,
    updatedAt,
    checksum: computeChecksum(data),
    data,
  };
}

function timestampSlug(date = new Date()): string {
  const pad = (n: number, len = 2) => String(n).padStart(len, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    "-",
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
    "-",
    pad(date.getMilliseconds(), 3),
  ].join("");
}

function parseEnvelopeText(
  raw: string,
): { ok: true; envelope: PlannerEnvelope } | { ok: false; error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (err) {
    return {
      ok: false,
      error: `JSON 解析失败: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "文件内容不是 JSON 对象" };
  }

  const obj = parsed as Record<string, unknown>;

  // Wrapped envelope format
  if ("schemaVersion" in obj || "data" in obj) {
    if (obj.schemaVersion !== 1) {
      return { ok: false, error: `不支持的存储结构版本: ${String(obj.schemaVersion)}` };
    }
    if (
      typeof obj.revision !== "number" ||
      !Number.isInteger(obj.revision) ||
      obj.revision < 0
    ) {
      return { ok: false, error: "revision 字段无效" };
    }
    if (typeof obj.updatedAt !== "string") {
      return { ok: false, error: "updatedAt 字段无效" };
    }
    const checked = validatePlannerData(obj.data);
    if (!checked.ok) {
      return { ok: false, error: checked.error };
    }
    const expectedChecksum = computeChecksum(checked.data);
    if (typeof obj.checksum !== "string" || obj.checksum !== expectedChecksum) {
      return { ok: false, error: "数据校验和 (SHA-256) 不匹配，疑似写入中断或损坏" };
    }
    return {
      ok: true,
      envelope: {
        schemaVersion: 1,
        revision: obj.revision,
        updatedAt: obj.updatedAt,
        checksum: expectedChecksum,
        data: checked.data,
      },
    };
  }

  // Raw PlannerData fallback (e.g. manually placed export)
  const rawChecked = validatePlannerData(obj);
  if (!rawChecked.ok) {
    return { ok: false, error: rawChecked.error };
  }
  return {
    ok: true,
    envelope: buildEnvelope(rawChecked.data, 1, new Date().toISOString()),
  };
}

function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    return code === "EPERM";
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function withFileLock<T>(filePath: string, fn: () => Promise<T>): Promise<T> {
  const { dir, lockPath } = storePaths(filePath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });

  const deadline = Date.now() + LOCK_TIMEOUT_MS;
  while (true) {
    try {
      const fh = await fs.open(lockPath, "wx", 0o600);
      try {
        await fh.writeFile(
          JSON.stringify({ pid: process.pid, createdAt: Date.now() }),
          "utf8",
        );
      } finally {
        await fh.close();
      }
      break;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code !== "EEXIST") throw err;

      try {
        const raw = await fs.readFile(lockPath, "utf8");
        const info = JSON.parse(raw) as { pid?: number; createdAt?: number };
        const age = Date.now() - (typeof info.createdAt === "number" ? info.createdAt : 0);
        const dead = typeof info.pid === "number" ? !isPidAlive(info.pid) : true;
        if ((dead && age > STALE_LOCK_DEAD_PID_MS) || age > STALE_LOCK_FORCE_MS) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      } catch {
        const stat = await fs.stat(lockPath).catch(() => null);
        if (stat && Date.now() - stat.mtimeMs > STALE_LOCK_DEAD_PID_MS) {
          await fs.unlink(lockPath).catch(() => {});
          continue;
        }
      }

      if (Date.now() >= deadline) {
        const lockErr = new Error("数据文件正在被其他进程写入，获取文件锁超时，请稍后重试");
        (lockErr as NodeJS.ErrnoException).code = "LOCK_TIMEOUT";
        throw lockErr;
      }
      await sleep(25 + Math.floor(Math.random() * 45));
    }
  }

  try {
    return await fn();
  } finally {
    await fs.unlink(lockPath).catch(() => {});
  }
}

async function atomicWriteText(targetPath: string, text: string): Promise<void> {
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const tmpPath = path.join(
    dir,
    `.${path.basename(targetPath)}.tmp.${process.pid}.${crypto.randomBytes(6).toString("hex")}`,
  );
  const fh = await fs.open(tmpPath, "w", 0o600);
  try {
    await fh.writeFile(text, "utf8");
    await fh.sync();
  } catch (err) {
    await fh.close().catch(() => {});
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  await fh.close();
  try {
    await fs.rename(tmpPath, targetPath);
  } catch (err) {
    await fs.unlink(tmpPath).catch(() => {});
    throw err;
  }
  // Best-effort directory fsync for rename durability on POSIX filesystems.
  try {
    const dirFh = await fs.open(dir, "r");
    try {
      await dirFh.sync();
    } finally {
      await dirFh.close();
    }
  } catch {
    // Ignore platforms/filesystems that disallow fsync on directory fds.
  }
}

async function atomicWriteJson(targetPath: string, value: unknown): Promise<void> {
  await atomicWriteText(targetPath, `${JSON.stringify(value, null, 2)}\n`);
}

async function readJsonFilesNewestFirst(dir: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(dir, { withFileTypes: true });
    const files = entries
      .filter((e) => e.isFile() && e.name.endsWith(".json"))
      .map((e) => e.name)
      .sort()
      .reverse();
    return files;
  } catch {
    return [];
  }
}

async function quarantineCorruptedFile(
  filePath: string,
  rawBytes: string,
): Promise<string> {
  const { corruptedDir } = storePaths(filePath);
  await fs.mkdir(corruptedDir, { recursive: true, mode: 0o700 });
  const existing = await readJsonFilesNewestFirst(corruptedDir);
  if (existing.length > 0) {
    const latestPath = path.join(corruptedDir, existing[0]);
    const latestRaw = await fs.readFile(latestPath, "utf8").catch(() => null);
    if (latestRaw === rawBytes) return latestPath;
  }
  const dest = path.join(corruptedDir, `planner-${timestampSlug()}.corrupted.json`);
  await atomicWriteText(dest, rawBytes);
  return dest;
}

async function tryRecoverFromBackups(
  filePath: string,
): Promise<{ envelope: PlannerEnvelope; source: string } | null> {
  const { lastGoodPath, backupsDir, snapshotsDir } = storePaths(filePath);
  const candidates: Array<{ fullPath: string; label: string }> = [
    { fullPath: lastGoodPath, label: "last-good.json" },
  ];

  for (const name of await readJsonFilesNewestFirst(backupsDir)) {
    candidates.push({ fullPath: path.join(backupsDir, name), label: `backups/${name}` });
  }
  for (const name of await readJsonFilesNewestFirst(snapshotsDir)) {
    candidates.push({
      fullPath: path.join(snapshotsDir, name),
      label: `backups/snapshots/${name}`,
    });
  }

  for (const c of candidates) {
    const raw = await fs.readFile(c.fullPath, "utf8").catch(() => null);
    if (raw === null) continue;
    const parsed = parseEnvelopeText(raw);
    if (parsed.ok) {
      return { envelope: parsed.envelope, source: c.label };
    }
  }
  return null;
}

async function countBackups(filePath: string): Promise<{ backupCount: number; snapshotCount: number }> {
  const { backupsDir, snapshotsDir } = storePaths(filePath);
  const [rolling, snapshots] = await Promise.all([
    readJsonFilesNewestFirst(backupsDir),
    readJsonFilesNewestFirst(snapshotsDir),
  ]);
  return { backupCount: rolling.length, snapshotCount: snapshots.length };
}

async function readStoreUnlocked(
  filePath: string,
  options: { quarantineOnCorrupt: boolean },
): Promise<
  Omit<ReadStoreResult, "backgroundsRevision" | "subtaskDetailsRevision"> & {
    mainExisted: boolean;
    mainWasCorrupt: boolean;
  }
> {
  const { mainPath } = storePaths(filePath);
  const counts = await countBackups(filePath);

  let raw: string | null = null;
  try {
    raw = await fs.readFile(mainPath, "utf8");
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code !== "ENOENT") throw err;
  }

  if (raw === null) {
    const recovered = await tryRecoverFromBackups(filePath);
    if (recovered) {
      return {
        envelope: recovered.envelope,
        filePath: mainPath,
        ...counts,
        recoveredFromBackup: recovered.source,
        mainExisted: false,
        mainWasCorrupt: false,
      };
    }
    const empty = createEmptyPlannerData();
    return {
      envelope: buildEnvelope(empty, 0, ""),
      filePath: mainPath,
      ...counts,
      mainExisted: false,
      mainWasCorrupt: false,
    };
  }

  const parsed = parseEnvelopeText(raw);
  if (parsed.ok) {
    return {
      envelope: parsed.envelope,
      filePath: mainPath,
      ...counts,
      mainExisted: true,
      mainWasCorrupt: false,
    };
  }

  let quarantinePath: string | undefined;
  if (options.quarantineOnCorrupt) {
    quarantinePath = await quarantineCorruptedFile(mainPath, raw).catch(() => undefined);
  }
  const recovered = await tryRecoverFromBackups(filePath);
  if (recovered) {
    return {
      envelope: recovered.envelope,
      filePath: mainPath,
      ...counts,
      recoveredFromBackup: recovered.source,
      mainExisted: true,
      mainWasCorrupt: true,
    };
  }

  throw new CorruptedStoreError(
    `主数据文件校验失败（${parsed.error}），且未找到可用备份。原文件已保留${quarantinePath ? `并隔离至 ${quarantinePath}` : ""}，为避免覆盖个人数据已阻止写入。`,
    quarantinePath,
  );
}

async function pruneRollingBackups(backupsDir: string): Promise<void> {
  const files = await readJsonFilesNewestFirst(backupsDir);
  if (files.length <= MAX_ROLLING_BACKUPS) return;
  const stale = files.slice(MAX_ROLLING_BACKUPS);
  await Promise.all(
    stale.map((name) => fs.unlink(path.join(backupsDir, name)).catch(() => {})),
  );
}

function sanitizeLabel(label: string): string {
  const clean = label.replace(/[^a-zA-Z0-9_-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 40);
  return clean || "manual";
}

export async function readPlannerStore(
  filePath = getDefaultDataFilePath(),
): Promise<ReadStoreResult> {
  const [res, bgStore, subDetailsStore] = await Promise.all([
    readStoreUnlocked(filePath, { quarantineOnCorrupt: true }),
    readLineBackgroundsUnlocked(filePath),
    readSubtaskDetailsUnlocked(filePath),
  ]);
  return {
    envelope: hydrateEnvelope(
      res.envelope,
      bgStore.backgrounds,
      subDetailsStore.details,
    ),
    filePath: res.filePath,
    backupCount: res.backupCount,
    snapshotCount: res.snapshotCount,
    backgroundsRevision: bgStore.revision,
    subtaskDetailsRevision: subDetailsStore.revision,
    recoveredFromBackup: res.recoveredFromBackup,
  };
}

export async function mutatePlannerStore(
  operation: PlannerOperation,
  filePath = getDefaultDataFilePath(),
): Promise<ReadStoreResult & { createdId?: string }> {
  return withFileLock(filePath, async () => {
    const paths = storePaths(filePath);
    const [current, currentBg, currentSubDetails] = await Promise.all([
      readStoreUnlocked(filePath, { quarantineOnCorrupt: true }),
      readLineBackgroundsUnlocked(filePath),
      readSubtaskDetailsUnlocked(filePath),
    ]);

    const currentHydrated = hydrateSidecarFields(
      current.envelope.data,
      currentBg.backgrounds,
      currentSubDetails.details,
    );

    const { next, changed, createdId } = applyPlannerOperation(
      currentHydrated,
      operation,
    );

    // If main file was missing/corrupt and we recovered from backup, persist recovery even on no-op.
    const shouldHealMain = !changed && current.recoveredFromBackup !== undefined;
    if (!changed && !shouldHealMain) {
      return {
        envelope: hydrateEnvelope(
          current.envelope,
          currentBg.backgrounds,
          currentSubDetails.details,
        ),
        filePath: current.filePath,
        backupCount: current.backupCount,
        snapshotCount: current.snapshotCount,
        backgroundsRevision: currentBg.revision,
        subtaskDetailsRevision: currentSubDetails.revision,
        recoveredFromBackup: current.recoveredFromBackup,
        createdId,
      };
    }

    const validated = validatePlannerData(next);
    if (!validated.ok) {
      throw new Error(`写入前校验失败，已中止保存: ${validated.error}`);
    }

    const nextMainData = stripSidecarFieldsForMainStore(validated.data);
    const currentMainClean = stripSidecarFieldsForMainStore(current.envelope.data);
    const mainChanged =
      JSON.stringify(currentMainClean) !== JSON.stringify(nextMainData) ||
      JSON.stringify(current.envelope.data) !== JSON.stringify(nextMainData);

    const nextBgMap = extractLineBackgrounds(validated.data);
    const bgChanged = !areStringMapsEqual(currentBg.backgrounds, nextBgMap);

    const nextSubDetailsMap = extractSubtaskDetails(validated.data);
    const subDetailsChanged = !areStringMapsEqual(
      currentSubDetails.details,
      nextSubDetailsMap,
    );

    const hadContent =
      current.envelope.data.lines.length > 0 || current.envelope.data.tasks.length > 0;
    const ts = timestampSlug();

    let finalMainEnvelope = current.envelope;
    if (mainChanged || shouldHealMain) {
      // Save pre-mutation backup whenever existing valid state is non-empty or already persisted.
      if (current.mainExisted && !current.mainWasCorrupt) {
        const backupFile = path.join(
          paths.backupsDir,
          `planner-${ts}-rev${current.envelope.revision}.json`,
        );
        await atomicWriteJson(backupFile, current.envelope);
        await pruneRollingBackups(paths.backupsDir);
      }

      // Permanent non-pruned safety snapshots for high-impact operations.
      if (hadContent && operation.op === "clearAll") {
        const snapFile = path.join(
          paths.snapshotsDir,
          `planner-${ts}-rev${current.envelope.revision}-before-clear.json`,
        );
        await atomicWriteJson(snapFile, current.envelope);
      } else if (hadContent && operation.op === "importMerge") {
        const snapFile = path.join(
          paths.snapshotsDir,
          `planner-${ts}-rev${current.envelope.revision}-pre-import.json`,
        );
        await atomicWriteJson(snapFile, current.envelope);
      }

      finalMainEnvelope = mainChanged
        ? buildEnvelope(nextMainData, current.envelope.revision + 1, new Date().toISOString())
        : current.envelope;

      await atomicWriteJson(paths.mainPath, finalMainEnvelope);
      await atomicWriteJson(paths.lastGoodPath, finalMainEnvelope);
    }

    let finalBgEnvelope = currentBg;
    if (bgChanged) {
      if (
        operation.op === "clearAll" &&
        Object.keys(currentBg.backgrounds).length > 0
      ) {
        const bgSnapFile = path.join(
          paths.lineBackgroundsBackupsDir,
          `line-backgrounds-${ts}-rev${currentBg.revision}-before-clear.json`,
        );
        await atomicWriteJson(bgSnapFile, currentBg);
      }

      finalBgEnvelope = {
        schemaVersion: 1,
        revision: currentBg.revision + 1,
        updatedAt: new Date().toISOString(),
        backgrounds: nextBgMap,
      };
      await atomicWriteJson(paths.lineBackgroundsPath, finalBgEnvelope);
      await atomicWriteJson(paths.lineBackgroundsLastGoodPath, finalBgEnvelope);
    }

    let finalSubDetailsEnvelope = currentSubDetails;
    if (subDetailsChanged) {
      if (Object.keys(currentSubDetails.details).length > 0) {
        if (operation.op === "clearAll") {
          const snapFile = path.join(
            paths.subtaskDetailsSnapshotsDir,
            `subtask-details-${ts}-rev${currentSubDetails.revision}-before-clear.json`,
          );
          await atomicWriteJson(snapFile, currentSubDetails);
        } else {
          const rollingFile = path.join(
            paths.subtaskDetailsBackupsDir,
            `subtask-details-${ts}-rev${currentSubDetails.revision}.json`,
          );
          await atomicWriteJson(rollingFile, currentSubDetails);
          await pruneRollingBackups(paths.subtaskDetailsBackupsDir);
        }
      }

      finalSubDetailsEnvelope = {
        schemaVersion: 1,
        revision: currentSubDetails.revision + 1,
        updatedAt: new Date().toISOString(),
        details: nextSubDetailsMap,
      };
      await atomicWriteJson(paths.subtaskDetailsPath, finalSubDetailsEnvelope);
      await atomicWriteJson(
        paths.subtaskDetailsLastGoodPath,
        finalSubDetailsEnvelope,
      );
    }

    const counts = await countBackups(filePath);
    return {
      envelope: hydrateEnvelope(
        finalMainEnvelope,
        finalBgEnvelope.backgrounds,
        finalSubDetailsEnvelope.details,
      ),
      filePath: paths.mainPath,
      ...counts,
      backgroundsRevision: finalBgEnvelope.revision,
      subtaskDetailsRevision: finalSubDetailsEnvelope.revision,
      createdId,
    };
  });
}

export async function createManualSnapshot(
  label = "manual",
  filePath = getDefaultDataFilePath(),
): Promise<{
  snapshotPath: string;
  snapshotName: string;
  revision: number;
  backupCount: number;
  snapshotCount: number;
}> {
  return withFileLock(filePath, async () => {
    const paths = storePaths(filePath);
    const current = await readStoreUnlocked(filePath, { quarantineOnCorrupt: true });
    const snapshotName = `planner-${timestampSlug()}-rev${current.envelope.revision}-${sanitizeLabel(label)}.json`;
    const snapshotPath = path.join(paths.snapshotsDir, snapshotName);
    await atomicWriteJson(snapshotPath, current.envelope);
    const counts = await countBackups(filePath);
    return {
      snapshotPath,
      snapshotName,
      revision: current.envelope.revision,
      ...counts,
    };
  });
}

export async function listBackups(
  filePath = getDefaultDataFilePath(),
): Promise<BackupEntry[]> {
  const { backupsDir, snapshotsDir } = storePaths(filePath);
  const [rollingNames, snapshotNames] = await Promise.all([
    readJsonFilesNewestFirst(backupsDir),
    readJsonFilesNewestFirst(snapshotsDir),
  ]);

  const toEntries = async (
    dir: string,
    names: string[],
    kind: "rolling" | "snapshot",
  ): Promise<BackupEntry[]> => {
    const out: BackupEntry[] = [];
    for (const name of names) {
      const st = await fs.stat(path.join(dir, name)).catch(() => null);
      if (!st) continue;
      out.push({ name, kind, size: st.size, mtimeMs: st.mtimeMs });
    }
    return out;
  };

  const [snapshots, rolling] = await Promise.all([
    toEntries(snapshotsDir, snapshotNames, "snapshot"),
    toEntries(backupsDir, rollingNames, "rolling"),
  ]);
  return [...snapshots, ...rolling];
}
