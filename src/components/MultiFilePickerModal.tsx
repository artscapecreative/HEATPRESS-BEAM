import React, { useEffect, useState } from 'react';
import { X } from 'lucide-react';
import { PLACEMENT_PRESETS } from '../shared/catalog.ts';
import type { ControlTarget, JobFileEntry, JobMapping } from '../types.ts';

interface MultiFilePickerModalProps {
  job: JobMapping;
  defaultTarget: ControlTarget;
  onSelectFile: (file: JobFileEntry, target: ControlTarget, job: JobMapping) => void;
  onClose: () => void;
}

export const MultiFilePickerModal: React.FC<MultiFilePickerModalProps> = ({
  job,
  defaultTarget,
  onSelectFile,
  onClose,
}) => {
  const [target, setTarget] = useState<ControlTarget>(defaultTarget);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
        return;
      }
      const num = Number(e.key);
      if (Number.isInteger(num) && num >= 1 && num <= job.files.length) {
        onSelectFile(job.files[num - 1], target, job);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [job, onClose, onSelectFile, target]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="w-full max-w-3xl rounded-xl border border-slate-700/80 bg-[#141820] p-6 shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-4 border-b border-slate-800 pb-4">
          <div className="min-w-0">
            <p className="font-mono text-xs text-amber-400">
              {job.orderNumber} · {job.files.length} files found
              {job.source === 'yoprint_live' ? ' · YoPrint Live' : job.source === 'yoprint_sample' ? ' · YoPrint Sample' : ' · Local Map'}
            </p>
            <h2 className="mt-1 font-display text-2xl font-semibold tracking-wide text-white">
              {job.customerName} — {job.jobTitle}
            </h2>
            <p className="mt-0.5 text-sm text-slate-400">{job.garmentSummary}</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close file picker"
            className="rounded-lg p-2 text-slate-400 transition-colors hover:bg-slate-800 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Target press selector */}
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-slate-300">Send selected artwork to:</span>
          <div className="flex items-center gap-1 rounded-lg bg-[#0d1015] p-1">
            {([
              { id: 'A', label: 'Press A' },
              { id: 'B', label: 'Press B' },
              { id: 'BOTH', label: 'Both Presses' },
            ] as const).map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setTarget(opt.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
                  target === opt.id
                    ? 'bg-amber-500 text-black'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* File cards */}
        <div className="mt-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {job.files.map((file, idx) => {
            const presetLabel =
              PLACEMENT_PRESETS.find((p) => p.id === file.presetId)?.label ?? file.presetId;
            return (
              <button
                key={file.id}
                type="button"
                onClick={() => onSelectFile(file, target, job)}
                className="group flex flex-col overflow-hidden rounded-lg border border-slate-800 bg-[#0d1015] text-left transition-colors hover:border-amber-500/80"
              >
                <div className="relative flex aspect-[4/3] w-full items-center justify-center bg-black p-4">
                  <img
                    src={file.url}
                    alt={file.name}
                    referrerPolicy="no-referrer"
                    className="h-full w-full object-contain transition-transform duration-200 group-hover:scale-[1.03]"
                  />
                  <span className="absolute left-2 top-2 rounded bg-black/80 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                    Key {idx + 1}
                  </span>
                </div>
                <div className="flex flex-1 flex-col p-3">
                  <p className="truncate text-sm font-medium text-white group-hover:text-amber-400">
                    {file.name}
                  </p>
                  <p className="mt-1 font-mono text-[11px] text-slate-400">
                    {file.type === 'production_file' ? 'Production file' : 'Mockup proof'} · {presetLabel} · {file.widthIn}" W
                  </p>
                  {file.notes && (
                    <p className="mt-1.5 text-xs text-slate-500">{file.notes}</p>
                  )}
                </div>
              </button>
            );
          })}
        </div>

        <p className="mt-4 text-xs text-slate-500">
          Tap a file card or press number keys 1–{job.files.length} to project immediately. Press Esc to cancel.
        </p>
      </div>
    </div>
  );
};
