/**
 * GDM scheduler (MVP): start/stop times per queue, actions after done.
 * Kept simple: one default queue, hourly windows, shutdown-after-done flag.
 */
import { exec } from "child_process";

export interface ScheduleDef {
  enabled: boolean;
  startHour: number; // 0-23
  startMinute: number;
  endHour: number;
  endMinute: number;
  shutdownWhenDone: boolean;
}

export class Scheduler {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    private getDef: () => ScheduleDef,
    private onStart: () => void,
    private onStop: () => void
  ) {}

  run() {
    if (this.timer) return;
    this.timer = setInterval(() => this.check(), 30_000);
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private lastWindowActive = false;
  private check() {
    const d = this.getDef();
    if (!d.enabled) return;
    const now = new Date();
    const minutes = now.getHours() * 60 + now.getMinutes();
    const startM = d.startHour * 60 + d.startMinute;
    const endM = d.endHour * 60 + d.endMinute;
    const active = startM <= endM ? minutes >= startM && minutes < endM : minutes >= startM || minutes < endM;
    if (active && !this.lastWindowActive) this.onStart();
    if (!active && this.lastWindowActive) this.onStop();
    this.lastWindowActive = active;
  }

  static shutdownPC() {
    exec("shutdown /s /t 60");
  }
}
