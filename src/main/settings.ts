/**
 * GDM app settings — one small JSON in userData, loaded at startup and
 * saved (debounced) through the settings IPC surface.
 */
import fs from "fs";
import path from "path";
import { ScheduleDef } from "./scheduler";

export interface GdmSettings {
  /** global speed limit in bytes/sec; 0 = unlimited */
  speedLimitBytes: number;
  /** download scheduler window */
  schedule: ScheduleDef;
}

export const DEFAULT_SETTINGS: GdmSettings = {
  speedLimitBytes: 0, // unlimited by default — speed is king
  schedule: {
    enabled: false,
    startHour: 2,
    startMinute: 0,
    endHour: 8,
    endMinute: 0,
    shutdownWhenDone: false,
  },
};

function load(file: string): Partial<GdmSettings> {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
}

export class SettingsStore {
  private data: GdmSettings;
  private file: string;
  private timer: NodeJS.Timeout | null = null;

  constructor(file: string) {
    this.file = file;
    const raw = load(file);
    this.data = {
      ...DEFAULT_SETTINGS,
      ...raw,
      schedule: { ...DEFAULT_SETTINGS.schedule, ...(raw.schedule || {}) },
    };
  }

  get value(): GdmSettings {
    return this.data;
  }

  update(patch: Partial<GdmSettings>): GdmSettings {
    this.data = { ...this.data, ...patch };
    if (patch.schedule) this.data.schedule = { ...this.data.schedule, ...patch.schedule };
    this.queueSave();
    return this.data;
  }

  private queueSave() {
    if (this.timer) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      try {
        fs.writeFileSync(this.file, JSON.stringify(this.data, null, 2));
      } catch {
        /* transient — retry on the next update */
      }
    }, 300);
  }
}
