import { Injectable, Inject, Logger } from '@nestjs/common';
import { PgBoss } from 'pg-boss';
import { JOB_BOSS } from './job.service';
import type { JobName } from './job.types';

// ─── JobScheduler ──────────────────────────────────────────────────────────────
// Registers recurring (cron) job schedules via pg-boss.
//
// pg-boss schedule() vs send():
//   schedule() creates a *named cron schedule* stored in pgboss.schedule.
//   On each cron tick pg-boss calls send() with singletonKey=name, so only one
//   instance of the job is queued even if multiple API pods are running.
//   This makes cron jobs safe for horizontally-scaled deployments out of the box.
//
// Idempotency of schedule() itself:
//   Calling schedule() with the same name and cron updates the stored schedule
//   in-place — safe to run on every app start without creating duplicates.
//
// Jobs not listed here (issue-certificate, send-webhook, notify-deal-accepted,
// generate-certificate-pdf) are enqueued by application code.

// All cron expressions are UTC.
const CRON_SCHEDULES: Partial<Record<JobName, string>> = {
  'expire-sessions': '*/5 * * * *',
  'expire-offers': '*/30 * * * *',
  'send-reminders': '*/5 * * * *',
  // Re-enqueues issue-certificate for accepted deals that missed a certificate.
  'reconcile-certificates': '*/15 * * * *',
  'reset-monthly-billing': '0 0 1 * *',
  // Offset from each other so the two nightly sweeps don't overlap.
  'archive-deal-events': '0 2 * * *',
  'purge-expired-signing-data': '0 3 * * *',
};

@Injectable()
export class JobScheduler {
  private readonly logger = new Logger(JobScheduler.name);

  constructor(@Inject(JOB_BOSS) private readonly boss: PgBoss) {}

  // Called explicitly by JobWorker.onApplicationBootstrap() after boss.start()
  // completes — see the comment there for why this isn't its own
  // OnApplicationBootstrap hook.
  async registerSchedules(): Promise<void> {
    const names = Object.keys(CRON_SCHEDULES) as JobName[];
    for (const name of names) {
      await this.boss.schedule(name, CRON_SCHEDULES[name]!, {}, {
        tz: 'UTC',
        // Month-stamped so re-registration after a restart on the 1st doesn't
        // fire the billing reset again.
        ...(name === 'reset-monthly-billing' && {
          singletonKey: `reset-monthly-billing:${new Date().toISOString().slice(0, 7)}`,
        }),
      });
    }
    this.logger.log(`Cron schedules registered: ${names.join(', ')}`);
  }
}
