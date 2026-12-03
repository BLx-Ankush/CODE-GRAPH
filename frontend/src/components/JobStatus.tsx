// One status component for every in-flight job (import, analysis, Builder,
// validation). Dots Engine draws the loader; the text carries the meaning.
import { DotMatrix } from '@/components/ui/dot-matrix/dot-matrix';
import { useStore, type JobKind, type JobState } from '@/state/store';
import { cls, useReducedMotion } from '@/lib/motion';

const kb = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(2)} MB`);

const COLORS = { running: '#60A5FA', succeeded: '#22C55E', failed: '#EF4444' } as const;

export function JobIndicator({ job, compact }: { job: JobState; compact?: boolean }) {
  const reduced = useReducedMotion();
  const transfer = job.status === 'running' && job.progress?.phase === 'transfer';
  const analysis = job.status === 'running' && (job.kind === 'import' || job.kind === 'refresh') && !transfer;
  const pattern = job.status === 'succeeded' ? 'check' : job.status === 'failed' ? 'cross' : transfer ? 'progressRing' : analysis ? 'radar' : 'orbit';
  const value = transfer && job.progress && job.progress.total > 0 ? job.progress.loaded / job.progress.total : 0;
  return (
    <div className={cls('cg-job', compact && 'cg-job--compact', `is-${job.status}`)} data-testid={`job-${job.kind}`} data-status={job.status}>
      <DotMatrix
        pattern={pattern}
        lattice="circle"
        size={compact ? 18 : 30}
        value={value}
        color={COLORS[job.status]}
        state={reduced ? 'paused' : 'running'}
        look={{ grid: 9, morph: reduced ? 'none' : 'fly', dot: transfer ? 'star' : 'round' }}
        aria-hidden="true"
      />
      <div className="cg-job__text">
        <span className="cg-job__stage">{job.stage}</span>
        {job.progress && job.status === 'running' && (
          <span className="cg-job__detail">
            {job.progress.phase === 'transfer'
              ? `Transfer ${kb(job.progress.loaded)} of ${kb(job.progress.total)}`
              : `Transfer complete (${kb(job.progress.total)}) · analysis running`}
          </span>
        )}
        {job.message && <span className="cg-job__detail">{job.message}</span>}
      </div>
    </div>
  );
}

export function JobStatus({ kinds, compact }: { kinds: JobKind[]; compact?: boolean }) {
  const job = useStore((s) => kinds.map((k) => s.jobs[k]).find(Boolean));
  if (!job) return null;
  return <JobIndicator job={job} compact={compact} />;
}
