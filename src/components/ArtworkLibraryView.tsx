import React, { useRef, useState } from 'react';
import { Trash2, Upload } from 'lucide-react';
import { PLACEMENT_PRESETS } from '../shared/catalog.ts';
import type { ArtworkItem, ControlTarget } from '../types.ts';

interface ArtworkLibraryViewProps {
  artworks: ArtworkItem[];
  onUploadArtwork: (payload: {
    name: string;
    dataUrl: string;
    aspectRatio: number;
    defaultWidthIn: number;
    defaultPresetId: string;
    category: ArtworkItem['category'];
    notes?: string;
  }) => Promise<void>;
  onDeleteArtwork: (id: string) => Promise<void>;
  onLoadToPress: (art: ArtworkItem, target: ControlTarget) => void;
}

export const ArtworkLibraryView: React.FC<ArtworkLibraryViewProps> = ({
  artworks,
  onUploadArtwork,
  onDeleteArtwork,
  onLoadToPress,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [category, setCategory] = useState<ArtworkItem['category']>('Full Front');
  const [presetId, setPresetId] = useState('full_front');
  const [defaultWidthIn, setDefaultWidthIn] = useState(11);
  const [notes, setNotes] = useState('');
  const [filterCat, setFilterCat] = useState<string>('All');

  const processFile = async (file: File) => {
    setError(null);
    if (!file.type.startsWith('image/')) {
      setError('Please select a PNG, JPG, WebP, GIF, or SVG artwork file.');
      return;
    }
    if (file.size > 11 * 1024 * 1024) {
      setError('File is too large. Please upload artwork under 11 MB.');
      return;
    }
    setUploading(true);
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(new Error('Could not read file.'));
        reader.readAsDataURL(file);
      });

      const aspectRatio = await new Promise<number>((resolve) => {
        const img = new Image();
        img.onload = () => resolve(img.naturalHeight > 0 ? img.naturalWidth / img.naturalHeight : 1);
        img.onerror = () => resolve(1);
        img.src = dataUrl;
      });

      await onUploadArtwork({
        name: file.name,
        dataUrl,
        aspectRatio: Number(aspectRatio.toFixed(3)),
        defaultWidthIn,
        defaultPresetId: presetId,
        category,
        notes: notes.trim() || undefined,
      });
      setNotes('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Upload failed.');
    } finally {
      setUploading(false);
    }
  };

  const handleDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) void processFile(file);
  };

  const filtered =
    filterCat === 'All' ? artworks : artworks.filter((a) => a.category === filterCat);

  return (
    <div className="mx-auto max-w-6xl space-y-8 px-6 py-8">
      <div className="flex flex-wrap items-end justify-between gap-4 border-b border-slate-800 pb-6">
        <div>
          <h1 className="font-display text-3xl font-semibold tracking-wide text-white">
            Transfer Artwork Library
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Upload print-ready PNG, SVG, JPG, or WebP files and send them directly to Press A, Press B, or both platens.
          </p>
        </div>
        <p className="font-mono text-xs tabular-nums text-slate-400">
          {artworks.length} saved files
        </p>
      </div>

      {/* Upload zone */}
      <div className="grid gap-6 lg:grid-cols-[1.2fr_1fr]">
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={handleDrop}
          onClick={() => fileInputRef.current?.click()}
          className={`flex min-h-[190px] cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed p-6 text-center transition-colors ${
            dragging
              ? 'border-amber-400 bg-amber-500/10'
              : 'border-slate-700 bg-[#141820] hover:border-slate-500'
          }`}
        >
          <input
            ref={fileInputRef}
            type="file"
            accept="image/png,image/jpeg,image/webp,image/gif,image/svg+xml"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) void processFile(f);
              e.target.value = '';
            }}
          />
          <Upload className="h-7 w-7 text-amber-400" />
          <p className="mt-3 text-sm font-medium text-white">
            {uploading ? 'Uploading artwork...' : 'Drop artwork here or click to browse'}
          </p>
          <p className="mt-1 text-xs text-slate-400">
            Transparent PNG or dark-background graphics project sharpest on black screen mode
          </p>
          {error && <p className="mt-3 text-xs text-rose-400">{error}</p>}
        </div>

        <div className="rounded-xl border border-slate-800 bg-[#141820] p-5">
          <h2 className="text-sm font-semibold text-white">Default Placement for New Upload</h2>
          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs text-slate-400">Category</label>
              <select
                value={category}
                onChange={(e) => setCategory(e.target.value as ArtworkItem['category'])}
                className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                {(['Left Chest', 'Full Front', 'Full Back', 'Sleeve', 'Tag', 'Custom'] as const).map((c) => (
                  <option key={c} value={c}>{c}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Default Preset</label>
              <select
                value={presetId}
                onChange={(e) => {
                  const nextPreset = e.target.value;
                  setPresetId(nextPreset);
                  const found = PLACEMENT_PRESETS.find((p) => p.id === nextPreset);
                  if (found) setDefaultWidthIn(found.defaultWidthIn);
                }}
                className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white focus:border-amber-500 focus:outline-none"
              >
                {PLACEMENT_PRESETS.map((p) => (
                  <option key={p.id} value={p.id}>{p.label}</option>
                ))}
              </select>
            </div>
          </div>
          <div className="mt-3 grid gap-3 sm:grid-cols-[120px_1fr]">
            <div>
              <label className="mb-1 block text-xs text-slate-400">Width (in)</label>
              <input
                type="number"
                step="0.25"
                min={1}
                max={24}
                value={defaultWidthIn}
                onChange={(e) => setDefaultWidthIn(Number(e.target.value) || 4)}
                className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 font-mono text-sm tabular-nums text-white focus:border-amber-500 focus:outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs text-slate-400">Press Notes (optional)</label>
              <input
                type="text"
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder="e.g. 310°F, 12s, hot peel"
                className="w-full rounded-lg border border-slate-700 bg-[#0d1015] px-3 py-2 text-sm text-white placeholder:text-slate-600 focus:border-amber-500 focus:outline-none"
              />
            </div>
          </div>
        </div>
      </div>

      {/* Category filter */}
      <div className="flex flex-wrap items-center gap-1.5 border-b border-slate-800 pb-4">
        {['All', 'Full Front', 'Left Chest', 'Full Back', 'Sleeve', 'Tag', 'Custom'].map((cat) => (
          <button
            key={cat}
            type="button"
            onClick={() => setFilterCat(cat)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium whitespace-nowrap transition-colors ${
              filterCat === cat
                ? 'bg-slate-200 text-[#0d1015]'
                : 'text-slate-400 hover:bg-slate-800/70 hover:text-white'
            }`}
          >
            {cat}
          </button>
        ))}
      </div>

      {/* Artwork grid */}
      {filtered.length === 0 ? (
        <div className="rounded-xl border border-slate-800 bg-[#141820] px-6 py-12 text-center">
          <p className="text-sm text-slate-300">No artwork matches this filter.</p>
          <p className="mt-1 text-xs text-slate-500">Upload a file above or choose All.</p>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filtered.map((art) => (
            <div
              key={art.id}
              className="flex flex-col overflow-hidden rounded-xl border border-slate-800 bg-[#141820]"
            >
              <div className="flex aspect-[4/3] items-center justify-center bg-black p-5">
                <img
                  src={art.url}
                  alt={art.name}
                  referrerPolicy="no-referrer"
                  className="h-full w-full object-contain"
                />
              </div>
              <div className="flex flex-1 flex-col p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate text-sm font-medium text-white">{art.name}</p>
                    <p className="mt-0.5 font-mono text-[11px] tabular-nums text-slate-400">
                      {art.category} · {art.defaultWidthIn}" W · {art.source}
                    </p>
                  </div>
                  {art.source === 'upload' && (
                    <button
                      type="button"
                      onClick={() => void onDeleteArtwork(art.id)}
                      aria-label={`Delete ${art.name}`}
                      className="rounded p-1.5 text-slate-500 hover:bg-slate-800 hover:text-rose-400"
                    >
                      <Trash2 className="h-4 w-4" />
                    </button>
                  )}
                </div>
                {art.notes && (
                  <p className="mt-2 text-xs text-slate-500">{art.notes}</p>
                )}
                <div className="mt-4 flex items-center gap-2 pt-3 border-t border-slate-800/80">
                  <button
                    type="button"
                    onClick={() => onLoadToPress(art, 'A')}
                    className="flex-1 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-amber-500 hover:text-black"
                  >
                    Press A
                  </button>
                  <button
                    type="button"
                    onClick={() => onLoadToPress(art, 'B')}
                    className="flex-1 rounded-md bg-slate-800 px-2.5 py-1.5 text-xs font-medium text-white transition-colors hover:bg-cyan-400 hover:text-black"
                  >
                    Press B
                  </button>
                  <button
                    type="button"
                    onClick={() => onLoadToPress(art, 'BOTH')}
                    className="flex-1 rounded-md border border-slate-700 px-2.5 py-1.5 text-xs font-medium text-slate-200 transition-colors hover:border-amber-500 hover:text-amber-300"
                  >
                    Both
                  </button>
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
