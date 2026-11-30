import React, { useEffect, useMemo, useState } from 'react';
import {
  X,
  StickyNote,
  Lock,
  Users,
  Calendar,
  Pin,
  Tag,
  Plus,
  Briefcase,
  Paperclip,
  MessageSquare,
  Info,
  Clock,
  Loader2,
} from 'lucide-react';
import { Actividad, ColorAcentoNota, TipoNota, VisibilidadNota } from '../../types';
import { useModalBehavior } from '../../hooks/useModalBehavior';
import {
  formatDuration,
  getTodayLocalDateStr,
  shiftDateByDays,
  stripHtml,
} from '../../utils/formatters';

export interface MoverActividadANotaPayload {
  titulo: string;
  visibilidad: VisibilidadNota;
  fecha_recordatorio: string | null;
  etiquetas: string[];
  is_pinned: boolean;
  color_acento: ColorAcentoNota;
  tipo_nota?: TipoNota;
  accion_actividad: 'retirar' | 'pausar';
}

interface MoverActividadANotaModalProps {
  isOpen: boolean;
  onClose: () => void;
  actividad: Actividad | null;
  onConfirm: (payload: MoverActividadANotaPayload) => Promise<void>;
}

const slugifyTag = (raw?: string): string => {
  if (!raw) return '';
  return raw
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 30);
};

const getNextMondayDateStr = (): string => {
  const todayStr = getTodayLocalDateStr();
  const [y, m, d] = todayStr.split('-').map(Number);
  if (!y || !m || !d) return shiftDateByDays(todayStr, 3);
  const dt = new Date(y, m - 1, d);
  const dayOfWeek = dt.getDay(); // 0=domingo, 1=lunes
  const daysUntilMonday = dayOfWeek === 0 ? 1 : 8 - dayOfWeek;
  return shiftDateByDays(todayStr, daysUntilMonday);
};

export const MoverActividadANotaModal: React.FC<MoverActividadANotaModalProps> = ({
  isOpen,
  onClose,
  actividad,
  onConfirm,
}) => {
  const duracionMin = Number(actividad?.duracion_min) || 0;
  const puedeRetirar = duracionMin === 0;

  const [titulo, setTitulo] = useState('');
  const [visibilidad, setVisibilidad] = useState<VisibilidadNota>('personal');
  const [fechaRecordatorio, setFechaRecordatorio] = useState('');
  const [etiquetas, setEtiquetas] = useState<string[]>([]);
  const [tagInput, setTagInput] = useState('');
  const [isPinned, setIsPinned] = useState(false);
  const [retirarDeHoy, setRetirarDeHoy] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useModalBehavior(isOpen && Boolean(actividad), onClose);

  useEffect(() => {
    if (!isOpen || !actividad) return;
    const plain = stripHtml(actividad.descripcion || '').trim();
    const firstLine = plain
      .split('\n')
      .map((l) => l.trim())
      .find(Boolean) || '';
    const defaultTitle =
      firstLine.length > 110
        ? `${firstLine.slice(0, 107)}...`
        : firstLine || 'Actividad postergada';

    const defaultTags = ['por-iniciar'];
    const tipoSlug = slugifyTag(actividad.tipo_trabajo);
    if (tipoSlug && !defaultTags.includes(tipoSlug)) {
      defaultTags.push(tipoSlug);
    }

    setTitulo(defaultTitle);
    setVisibilidad('personal');
    setFechaRecordatorio('');
    setEtiquetas(defaultTags);
    setTagInput('');
    setIsPinned(false);
    setRetirarDeHoy((Number(actividad.duracion_min) || 0) === 0);
    setSubmitting(false);
    setErrorMsg(null);
  }, [isOpen, actividad]);

  const quickDates = useMemo(() => {
    const today = getTodayLocalDateStr();
    return {
      tomorrow: shiftDateByDays(today, 1),
      nextMonday: getNextMondayDateStr(),
      plus7: shiftDateByDays(today, 7),
    };
  }, [isOpen]);

  if (!isOpen || !actividad) return null;

  const addTag = () => {
    const clean = tagInput.trim().toLowerCase().slice(0, 40);
    if (!clean) return;
    if (!etiquetas.includes(clean) && etiquetas.length < 20) {
      setEtiquetas((prev) => [...prev, clean]);
    }
    setTagInput('');
  };

  const removeTag = (tag: string) => {
    setEtiquetas((prev) => prev.filter((t) => t !== tag));
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    const finalTitle = titulo.trim();
    if (!finalTitle) {
      setErrorMsg('El título de la nota es obligatorio.');
      return;
    }

    setSubmitting(true);
    setErrorMsg(null);
    try {
      const tipoLower = (actividad.tipo_trabajo || '').toLowerCase();
      const tipoNota: TipoNota =
        tipoLower.includes('desarrollo') ||
        tipoLower.includes('soporte') ||
        tipoLower.includes('infra')
          ? 'tecnica'
          : 'apunte';

      await onConfirm({
        titulo: finalTitle,
        visibilidad,
        fecha_recordatorio: fechaRecordatorio.trim() || null,
        etiquetas,
        is_pinned: isPinned,
        color_acento: 'amber',
        tipo_nota: tipoNota,
        accion_actividad: puedeRetirar && retirarDeHoy ? 'retirar' : 'pausar',
      });
    } catch (err: any) {
      setErrorMsg(err?.message || 'No se pudo mover la actividad a Notas.');
      setSubmitting(false);
    }
  };

  const evidenceCount = actividad.evidencias?.length || 0;

  return (
    <div
      className="fixed inset-0 z-50 flex items-end sm:items-center justify-center p-0 sm:p-4 bg-slate-900/55 dark:bg-black/70 backdrop-blur-[2px] animate-fadeIn"
      onClick={onClose}
    >
      <div
        className="w-full sm:max-w-lg bg-white dark:bg-[#161923] border border-slate-200 dark:border-white/[0.08] rounded-t-2xl sm:rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[92vh]"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between px-5 py-4 border-b border-slate-200/80 dark:border-white/[0.07] bg-slate-50/70 dark:bg-[#1A1E29]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-500/15 border border-amber-200/80 dark:border-amber-500/30 flex items-center justify-center text-amber-600 dark:text-amber-400">
              <StickyNote className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Mover actividad a Nota
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                Guárdala en espera y retómala cuando vayas a ejecutarla
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-200/60 dark:hover:bg-white/[0.06] transition-colors cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-5 space-y-4 overflow-y-auto">
          {/* Contextual banner */}
          {puedeRetirar ? (
            <div className="rounded-xl border border-amber-200/80 dark:border-amber-500/25 bg-amber-50/70 dark:bg-amber-500/10 p-3 space-y-2">
              <div className="flex items-start gap-2 text-xs text-amber-900 dark:text-amber-200">
                <Info className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
                <span>
                  Esta actividad tiene <strong>0 min</strong> registrados. Al moverla a Notas se retirará de la bitácora de hoy y dejará de arrastrarse en los próximos días.
                </span>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium text-amber-950 dark:text-amber-100 cursor-pointer pl-6 select-none">
                <input
                  type="checkbox"
                  checked={retirarDeHoy}
                  onChange={(e) => setRetirarDeHoy(e.target.checked)}
                  className="rounded border-amber-400 text-amber-600 focus:ring-amber-500 cursor-pointer"
                />
                <span>Retirar de la bitácora de hoy</span>
              </label>
            </div>
          ) : (
            <div className="rounded-xl border border-sky-200/80 dark:border-sky-500/25 bg-sky-50/70 dark:bg-sky-500/10 p-3 flex items-start gap-2 text-xs text-sky-900 dark:text-sky-200">
              <Clock className="w-4 h-4 text-sky-600 dark:text-sky-400 shrink-0 mt-0.5" />
              <span>
                Esta actividad ya tiene <strong>{formatDuration(duracionMin)}</strong> trabajados. Para proteger tus horas registradas, <strong>se conservará en la bitácora de hoy</strong> pero se pausará su arrastre automático y quedará vinculada a esta Nota.
              </span>
            </div>
          )}

          {/* Título */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Título de la nota
            </label>
            <input
              type="text"
              value={titulo}
              onChange={(e) => setTitulo(e.target.value)}
              maxLength={250}
              placeholder="Ej. Configurar acceso VPN para cliente..."
              className="w-full px-3 py-2 text-sm rounded-xl border border-slate-200 dark:border-white/10 bg-white dark:bg-[#12151E] text-slate-900 dark:text-slate-100 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-500"
              autoFocus
            />
          </div>

          {/* Visibilidad */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Visibilidad
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setVisibilidad('personal')}
                className={`flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  visibilidad === 'personal'
                    ? 'bg-sky-50 dark:bg-sky-500/15 border-sky-400 dark:border-sky-500/50 text-sky-700 dark:text-sky-300'
                    : 'bg-white dark:bg-[#12151E] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-white/[0.04]'
                }`}
              >
                <Lock className="w-3.5 h-3.5" />
                <span>Personal (solo tú)</span>
              </button>
              <button
                type="button"
                onClick={() => setVisibilidad('equipo')}
                className={`flex items-center justify-center gap-2 px-3 py-2 rounded-xl border text-xs font-semibold transition-all cursor-pointer ${
                  visibilidad === 'equipo'
                    ? 'bg-sky-50 dark:bg-sky-500/15 border-sky-400 dark:border-sky-500/50 text-sky-700 dark:text-sky-300'
                    : 'bg-white dark:bg-[#12151E] border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-white/[0.04]'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Equipo (líder/equipo)</span>
              </button>
            </div>
          </div>

          {/* Recordatorio */}
          <div>
            <label className="block text-xs font-semibold text-slate-700 dark:text-slate-300 mb-1.5">
              Recordatorio (opcional)
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              <div className="relative flex-1 min-w-[155px]">
                <Calendar className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="date"
                  value={fechaRecordatorio}
                  onChange={(e) => setFechaRecordatorio(e.target.value)}
                  className="w-full pl-8 pr-2.5 py-1.5 text-xs rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#12151E] text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                />
              </div>
              <button
                type="button"
                onClick={() => setFechaRecordatorio('')}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                  fechaRecordatorio === ''
                    ? 'bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-900 border-transparent'
                    : 'border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                }`}
              >
                Sin fecha
              </button>
              <button
                type="button"
                onClick={() => setFechaRecordatorio(quickDates.tomorrow)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                  fechaRecordatorio === quickDates.tomorrow
                    ? 'bg-sky-600 text-white border-transparent'
                    : 'border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                }`}
              >
                Mañana
              </button>
              <button
                type="button"
                onClick={() => setFechaRecordatorio(quickDates.nextMonday)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                  fechaRecordatorio === quickDates.nextMonday
                    ? 'bg-sky-600 text-white border-transparent'
                    : 'border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                }`}
              >
                Próx. lunes
              </button>
              <button
                type="button"
                onClick={() => setFechaRecordatorio(quickDates.plus7)}
                className={`px-2 py-1.5 rounded-lg text-[11px] font-medium border transition-colors cursor-pointer ${
                  fechaRecordatorio === quickDates.plus7
                    ? 'bg-sky-600 text-white border-transparent'
                    : 'border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.05]'
                }`}
              >
                +7 días
              </button>
            </div>
          </div>

          {/* Etiquetas + Fijar */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-700 dark:text-slate-300 flex items-center gap-1.5">
                <Tag className="w-3.5 h-3.5 text-slate-400" />
                <span>Etiquetas</span>
              </label>
              <button
                type="button"
                onClick={() => setIsPinned((p) => !p)}
                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                  isPinned
                    ? 'bg-amber-50 dark:bg-amber-500/15 border-amber-300 dark:border-amber-500/40 text-amber-700 dark:text-amber-300'
                    : 'border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400 hover:bg-slate-50 dark:hover:bg-white/[0.05]'
                }`}
              >
                <Pin className="w-3.5 h-3.5" />
                <span>{isPinned ? 'Fijada en Notas' : 'Fijar en Notas'}</span>
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-1.5">
              {etiquetas.map((tag) => (
                <span
                  key={tag}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.07] text-slate-700 dark:text-slate-300 text-xs font-medium"
                >
                  #{tag}
                  <button
                    type="button"
                    onClick={() => removeTag(tag)}
                    className="text-slate-400 hover:text-rose-500 cursor-pointer"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
              <div className="inline-flex items-center gap-1">
                <input
                  type="text"
                  value={tagInput}
                  onChange={(e) => setTagInput(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      addTag();
                    }
                  }}
                  placeholder="+ etiqueta"
                  className="w-28 px-2 py-1 text-xs rounded-lg border border-slate-200 dark:border-white/10 bg-white dark:bg-[#12151E] text-slate-800 dark:text-slate-200 focus:outline-none focus:ring-1 focus:ring-sky-500/40"
                />
                {tagInput.trim() && (
                  <button
                    type="button"
                    onClick={addTag}
                    className="p-1 rounded-lg bg-slate-100 dark:bg-white/[0.07] text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-white/10 cursor-pointer"
                  >
                    <Plus className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Resumen de contexto conservado */}
          {(actividad.para_cliente || evidenceCount > 0 || actividad.comentarios) && (
            <div className="flex flex-wrap items-center gap-2 pt-1 text-[11px] text-slate-500 dark:text-slate-400">
              <span className="font-medium text-slate-600 dark:text-slate-300">Se conserva:</span>
              {actividad.para_cliente && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.05]">
                  <Briefcase className="w-3 h-3" />
                  {actividad.para_cliente}
                </span>
              )}
              {evidenceCount > 0 && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.05]">
                  <Paperclip className="w-3 h-3" />
                  {evidenceCount} evidencia{evidenceCount > 1 ? 's' : ''}
                </span>
              )}
              {actividad.comentarios && (
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 dark:bg-white/[0.05]">
                  <MessageSquare className="w-3 h-3" />
                  Comentarios
                </span>
              )}
            </div>
          )}

          {errorMsg && (
            <div className="p-2.5 rounded-xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200 dark:border-rose-500/30 text-xs text-rose-700 dark:text-rose-300">
              {errorMsg}
            </div>
          )}

          {/* Footer */}
          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-200/80 dark:border-white/[0.07]">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="px-4 py-2 text-xs font-medium text-slate-600 dark:text-slate-400 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-xl transition-colors cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-amber-600 hover:bg-amber-700 disabled:opacity-60 rounded-xl shadow-sm transition-colors cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>Moviendo...</span>
                </>
              ) : (
                <>
                  <StickyNote className="w-3.5 h-3.5" />
                  <span>Mover a Nota</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
