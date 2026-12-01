import React, { useState, useEffect } from 'react';
import {
  Paperclip,
  Download,
  Trash2,
  X,
  FileText,
  ChevronLeft,
  ChevronRight,
} from 'lucide-react';
import { Evidencia } from '../types';
import { confirmDialog } from './DialogHost';
import { useModalBehavior } from '../hooks/useModalBehavior';
import { isSafeResourceUrl } from '../utils/urlSafety';

interface EvidenceViewerModalProps {
  isOpen: boolean;
  evidencias: Evidencia[];
  initialIndex?: number;
  onClose: () => void;
  onDelete?: (evidenciaId: string) => void;
}

export const EvidenceViewerModal: React.FC<EvidenceViewerModalProps> = ({
  isOpen,
  evidencias,
  initialIndex = 0,
  onClose,
  onDelete,
}) => {
  const [currentIndex, setCurrentIndex] = useState(initialIndex);

  useModalBehavior(isOpen && evidencias.length > 0, onClose);

  useEffect(() => {
    setCurrentIndex(initialIndex);
  }, [initialIndex, isOpen]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!isOpen) return;
      if (e.key === 'ArrowLeft') handlePrev();
      if (e.key === 'ArrowRight') handleNext();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, currentIndex, evidencias.length]);

  if (!isOpen || evidencias.length === 0) return null;

  const current = evidencias[currentIndex] || evidencias[0];
  const currentName = current?.nombre || '';
  const currentSafeUrl = isSafeResourceUrl(current?.url) ? current.url : '';
  const isImage = current?.tipo?.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(currentName);
  const isPdf = current?.tipo?.includes('pdf') || currentName.toLowerCase().endsWith('.pdf');

  const handlePrev = () => {
    setCurrentIndex((prev) => (prev > 0 ? prev - 1 : evidencias.length - 1));
  };

  const handleNext = () => {
    setCurrentIndex((prev) => (prev < evidencias.length - 1 ? prev + 1 : 0));
  };

  const formatSize = (bytes?: number) => {
    if (!bytes) return '';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center p-2.5 sm:p-4 bg-black/80 backdrop-blur-md animate-fadeIn overflow-y-auto overflow-x-hidden"
      onClick={onClose}
      id="evidence-modal-backdrop"
    >
      <div
        role="dialog"
        aria-modal="true"
        className="relative max-w-4xl w-full bg-[#161922] border border-white/10 rounded-2xl sm:rounded-3xl shadow-2xl overflow-hidden flex flex-col my-auto max-h-[calc(100dvh-1.5rem)] sm:max-h-[90vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Modal Header */}
        <div className="flex items-center justify-between px-4 sm:px-5 py-3 sm:py-3.5 bg-[#1E222D] border-b border-white/10 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <span className="p-2 rounded-xl bg-sky-500/10 text-sky-500 border border-sky-500/30 flex items-center justify-center">
              <Paperclip className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <h3 className="text-sm font-semibold text-white truncate max-w-md" title={current.nombre}>
                {current.nombre}
              </h3>
              <p className="text-xs text-slate-400 flex items-center gap-2">
                <span>{formatSize(current.tamano)}</span>
                {evidencias.length > 1 && (
                  <>
                    <span>•</span>
                    <span className="font-bold text-sky-500">
                      {currentIndex + 1} de {evidencias.length}
                    </span>
                  </>
                )}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {currentSafeUrl && (
              <a
                href={currentSafeUrl}
                download={currentName}
                target="_blank"
                rel="noopener noreferrer"
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold text-slate-300 bg-[#1E222D] hover:bg-[#232836] hover:text-sky-500 border border-white/10 transition flex items-center gap-1.5"
                title="Descargar o abrir en pestaña nueva"
              >
                <Download className="w-3.5 h-3.5" />
                <span>Descargar</span>
              </a>
            )}
            {onDelete && current.id && (
              <button
                type="button"
                onClick={async () => {
                  if (await confirmDialog(`¿Eliminar evidencia "${current.nombre}"?`)) {
                    onDelete(current.id!);
                    if (evidencias.length <= 1) {
                      onClose();
                    } else if (currentIndex >= evidencias.length - 1) {
                      setCurrentIndex((prev) => prev - 1);
                    }
                  }
                }}
                className="px-3.5 py-1.5 rounded-full text-xs font-semibold text-rose-300 bg-rose-500/15 hover:bg-rose-500/25 border border-rose-500/30 transition flex items-center gap-1.5 cursor-pointer"
                title="Eliminar evidencia"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>Eliminar</span>
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-full text-slate-400 hover:text-white hover:bg-[#232836] transition cursor-pointer"
              title="Cerrar (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Modal Body / Preview */}
        <div className="relative flex-1 bg-black/60 flex items-center justify-center p-3 sm:p-4 min-h-0 max-h-[calc(100dvh-7rem)] overflow-auto select-none">
          {!currentSafeUrl ? (
            <div className="text-center p-8 bg-[#1E222D] rounded-2xl border border-white/10 max-w-sm">
              <p className="text-white font-medium text-sm mb-1">{currentName || 'Archivo'}</p>
              <p className="text-xs text-rose-400">La URL del archivo adjunto no es válida o no es segura para visualizar.</p>
            </div>
          ) : isImage ? (
            <img
              src={currentSafeUrl}
              alt={currentName}
              className="max-w-full max-h-[64vh] object-contain rounded-xl shadow-lg border border-white/10"
            />
          ) : isPdf ? (
            <div className="w-full h-full min-h-[500px] flex flex-col items-center justify-center">
              <iframe
                src={`${currentSafeUrl}#toolbar=0`}
                title={currentName}
                className="w-full h-[55vh] rounded-xl border border-white/10 bg-white"
              />
            </div>
          ) : (
            <div className="text-center p-8 bg-[#1E222D] rounded-2xl border border-white/10 max-w-sm">
              <div className="mb-3 flex justify-center text-slate-400">
                <FileText className="w-12 h-12" />
              </div>
              <p className="text-white font-medium text-sm mb-1">{currentName}</p>
              <p className="text-xs text-slate-400 mb-4">{formatSize(current.tamano)} • Documento</p>
              <a
                href={currentSafeUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-5 py-2.5 bg-sky-600 hover:bg-sky-700 text-white rounded-full text-xs font-bold shadow-lg shadow-sky-600/15 transition"
              >
                Abrir Archivo
              </a>
            </div>
          )}

          {/* Navigation Arrows for multi-evidence */}
          {evidencias.length > 1 && (
            <>
              <button
                type="button"
                onClick={handlePrev}
                className="absolute left-3 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-[#1E222D]/80 hover:bg-[#232836] text-white shadow-xl border border-white/10 transition cursor-pointer"
                title="Anterior (Flecha izquierda)"
              >
                <ChevronLeft className="w-5 h-5" />
              </button>
              <button
                type="button"
                onClick={handleNext}
                className="absolute right-3 top-1/2 -translate-y-1/2 p-2.5 rounded-full bg-[#1E222D]/80 hover:bg-[#232836] text-white shadow-xl border border-white/10 transition cursor-pointer"
                title="Siguiente (Flecha derecha)"
              >
                <ChevronRight className="w-5 h-5" />
              </button>
            </>
          )}
        </div>

        {/* Modal Thumbnails Strip (if > 1) */}
        {evidencias.length > 1 && (
          <div className="flex items-center gap-2 px-4 py-2.5 bg-[#1E222D] border-t border-white/10 overflow-x-auto">
            {evidencias.map((ev, idx) => {
              const evIsImg = ev.tipo?.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(ev.nombre);
              const isActive = idx === currentIndex;
              return (
                <button
                  key={ev.id || idx}
                  type="button"
                  onClick={() => setCurrentIndex(idx)}
                  className={`relative flex-shrink-0 w-12 h-12 rounded-xl overflow-hidden border-2 transition cursor-pointer ${
                    isActive ? 'border-sky-500 ring-2 ring-sky-500/30 scale-105' : 'border-white/10 opacity-60 hover:opacity-100'
                  }`}
                >
                  {evIsImg ? (
                    <img src={ev.url} alt="" className="w-full h-full object-cover" />
                  ) : (
                    <div className="w-full h-full bg-[#161922] flex items-center justify-center text-slate-400">
                      <FileText className="w-4 h-4" />
                    </div>
                  )}
                </button>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
