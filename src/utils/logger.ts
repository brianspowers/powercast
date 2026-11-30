import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';

export type LogLevel = 'debug' | 'info' | 'warn' | 'error';

const LOG_LEVEL_PRIORITY: Record<LogLevel, number> = {
  debug: 10,
  info: 20,
  warn: 30,
  error: 40,
};

const MAX_LOG_FILE_BYTES = 5 * 1024 * 1024; // 5 MB per file
const MAX_ROTATED_FILES = 5;
const LOG_FILENAME = 'powercast.log';

function getConfiguredLevel(): LogLevel {
  const lvl = config.logLevel;
  if (lvl in LOG_LEVEL_PRIORITY) {
    return lvl;
  }
  return 'debug';
}

function shouldLog(level: LogLevel): boolean {
  return LOG_LEVEL_PRIORITY[level] >= LOG_LEVEL_PRIORITY[getConfiguredLevel()];
}

function safeSerialize(value: unknown): string {
  if (value instanceof Error) {
    return JSON.stringify({
      name: value.name,
      message: value.message,
      stack: value.stack,
    });
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatLine(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): string {
  const ts = new Date().toISOString();
  const lvl = level.toUpperCase().padEnd(5, ' ');
  const base = `${ts} [${lvl}] [${scope}] ${message}`;
  if (meta && Object.keys(meta).length > 0) {
    return `${base} ${safeSerialize(meta)}`;
  }
  return base;
}

class FileLogWriter {
  private dirReady = false;

  private ensureDir(): void {
    if (this.dirReady) return;
    try {
      if (!fs.existsSync(config.logDir)) {
        fs.mkdirSync(config.logDir, { recursive: true });
      }
      this.dirReady = true;
    } catch {
      // Avoid crashing the app if log directory cannot be created
    }
  }

  public getLogFilePath(): string {
    return path.join(config.logDir, LOG_FILENAME);
  }

  private rotateIfNeeded(filePath: string): void {
    try {
      if (!fs.existsSync(filePath)) return;
      const stats = fs.statSync(filePath);
      if (stats.size < MAX_LOG_FILE_BYTES) return;

      // Delete oldest rotated file if it exists
      const oldest = path.join(config.logDir, `powercast.${MAX_ROTATED_FILES}.log`);
      if (fs.existsSync(oldest)) {
        fs.unlinkSync(oldest);
      }

      // Shift powercast.(n-1).log -> powercast.n.log
      for (let i = MAX_ROTATED_FILES - 1; i >= 1; i--) {
        const src = path.join(config.logDir, `powercast.${i}.log`);
        const dst = path.join(config.logDir, `powercast.${i + 1}.log`);
        if (fs.existsSync(src)) {
          fs.renameSync(src, dst);
        }
      }

      fs.renameSync(filePath, path.join(config.logDir, 'powercast.1.log'));
    } catch {
      // Ignore rotation errors to keep server running
    }
  }

  public write(line: string): void {
    if (!config.logToFile) return;
    this.ensureDir();
    if (!this.dirReady) return;

    const filePath = this.getLogFilePath();
    this.rotateIfNeeded(filePath);
    try {
      fs.appendFileSync(filePath, line + '\n', 'utf8');
    } catch {
      // Ignore disk write errors
    }
  }
}

const fileWriter = new FileLogWriter();

function emit(level: LogLevel, scope: string, message: string, meta?: Record<string, unknown>): void {
  if (!shouldLog(level)) return;

  const line = formatLine(level, scope, message, meta);

  if (level === 'error') {
    console.error(line);
  } else if (level === 'warn') {
    console.warn(line);
  } else {
    console.log(line);
  }

  fileWriter.write(line);
}

export interface ScopedLogger {
  debug(message: string, meta?: Record<string, unknown>): void;
  info(message: string, meta?: Record<string, unknown>): void;
  warn(message: string, meta?: Record<string, unknown>): void;
  error(message: string, meta?: Record<string, unknown>): void;
}

export function createLogger(scope: string): ScopedLogger {
  return {
    debug: (message: string, meta?: Record<string, unknown>) => emit('debug', scope, message, meta),
    info: (message: string, meta?: Record<string, unknown>) => emit('info', scope, message, meta),
    warn: (message: string, meta?: Record<string, unknown>) => emit('warn', scope, message, meta),
    error: (message: string, meta?: Record<string, unknown>) => emit('error', scope, message, meta),
  };
}

export function getLogFilePath(): string {
  return fileWriter.getLogFilePath();
}

export function readRecentLogs(maxLines = 200, levelFilter?: string): { filePath: string; lines: string[]; totalLines: number } {
  const filePath = fileWriter.getLogFilePath();
  if (!fs.existsSync(filePath)) {
    return { filePath, lines: [], totalLines: 0 };
  }

  const content = fs.readFileSync(filePath, 'utf8');
  let allLines = content.split(/\r?\n/).filter(Boolean);
  const totalLines = allLines.length;

  if (levelFilter) {
    const target = `[${levelFilter.toUpperCase().padEnd(5, ' ')}]`;
    allLines = allLines.filter(line => line.includes(target));
  }

  const clamped = Math.max(1, Math.min(maxLines, 2000));
  return {
    filePath,
    lines: allLines.slice(-clamped),
    totalLines,
  };
}
