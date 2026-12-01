import React, { useState, useMemo, useEffect } from 'react';
import {
  Calendar,
  User as UserIcon,
  Clock,
  Building2,
  Trash2,
  ExternalLink,
  Search,
  CheckCircle2,
  FileSpreadsheet,
  Filter,
  X,
  RotateCcw,
  Eye,
  FileText,
  Users,
  LayoutList,
  LayoutGrid,
  AlertTriangle,
} from 'lucide-react';
import { Bitacora, User, Actividad } from '../types';
import {
  formatDuration,
  formatDateDisplay,
  formatDateLong,
  getTodayLocalDateStr,
  getYesterdayLocalDateStr,
  stripHtml,
} from '../utils/formatters';
import { HistorialResumenModal } from './HistorialResumenModal';
import { EmptyState } from './EmptyState';
import { api } from '../services/api';

interface HistorialViewProps {
  historial: Bitacora[];
  users?: User[];
  currentUser?: User | null;
  onLoadBitacora: (bitacora: Bitacora) => void;
  onDeleteBitacora: (id: number) => Promise<boolean> | void;
}

export const HistorialView: React.FC<HistorialViewProps> = ({
  historial,
  users,
  currentUser,
  onLoadBitacora,
  onDeleteBitacora,
}) => {
  const [searchTerm, setSearchTerm] = useState('');
  const [dateFilter, setDateFilter] = useState('');
  const [colaboradorFilter, setColaboradorFilter] = useState('');
  const [selectedBitacoraForModal, setSelectedBitacoraForModal] = useState<Bitacora | null>(null);
  const [displayMode, setDisplayMode] = useState<'list' | 'grid'>('list');
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [hydratingId, setHydratingId] = useState<number | null>(null);
  const [liveHistorial, setLiveHistorial] = useState<Bitacora[]>(historial || []);
  const [serverTotal, setServerTotal] = useState<number>(historial?.length || 0);
  const [serverHasMore, setServerHasMore] = useState<boolean>(false);
  const [serverOffset, setServerOffset] = useState<number>(0);
  const [filtroActividades, setFiltroActividades] = useState<'activas' | 'todas' | 'estancadas'>('activas');
  const [visibleCount, setVisibleCount] = useState<number>(15);

  const PAGE_SIZE = 100;

  const isActividadInactiva = (act: Actividad, bitacoraFecha?: string): boolean => {
    if (act.estado === 'completada') return false;
    if (act.is_stagnant) return true;
    if (typeof act.dias_sin_cambio === 'number' && act.dias_sin_cambio >= 7) return true;
    const dateStr = act.updated_at || act.created_at || (bitacoraFecha ? `${bitacoraFecha} 12:00:00` : null);
    if (!dateStr) return false;
    const cleanStr = dateStr.includes('T') ? dateStr : dateStr.replace(' ', 'T');
    const ts = new Date(cleanStr).getTime();
    if (isNaN(ts)) return false;
    const days = Math.floor((Date.now() - ts) / (1000 * 60 * 60 * 24));
    return days >= 7;
  };

  const todayStr = useMemo(() => getTodayLocalDateStr(), []);
  const yesterdayStr = useMemo(() => getYesterdayLocalDateStr(), []);

  // Sincronizar actualizaciones de bitácoras desde el prop externo sin borrar registros paginados del servidor
  useEffect(() => {
    if (!historial || historial.length === 0) return;
    setLiveHistorial((prev) => {
      if (prev.length === 0) {
        return [...historial].sort((a, b) =>
          b.fecha > a.fecha ? 1 : b.fecha < a.fecha ? -1 : (b.id || 0) - (a.id || 0)
        );
      }
      const nextById = new Map<number, Bitacora>();
      prev.forEach((b) => {
        if (b.id !== undefined) nextById.set(b.id, b);
      });
      historial.forEach((b) => {
        if (b.id === undefined) return;
        const cached = nextById.get(b.id);
        if (cached && !cached.is_summary && b.is_summary) return;
        nextById.set(b.id, b);
      });
      return Array.from(nextById.values()).sort((a, b) =>
        b.fecha > a.fecha ? 1 : b.fecha < a.fecha ? -1 : (b.id || 0) - (a.id || 0)
      );
    });
  }, [historial]);

  const handleDeleteRow = async (id: number) => {
    const res = await onDeleteBitacora(id);
    if (res !== false) {
      setLiveHistorial((prev) => prev.filter((b) => b.id !== id));
      setServerTotal((prev) => Math.max(0, prev - 1));
    }
  };

  // Carga paginada ligera desde el servidor (summary=1) en montaje y al cambiar filtros
  const fetchFromServer = async (fecha?: string, colab?: string) => {
    setLoading(true);
    try {
      const page = await api.getBitacorasPaginated({
        fecha: fecha || undefined,
        colaborador: colab || undefined,
        requestingUserId: currentUser?.id,
        limit: PAGE_SIZE,
        offset: 0,
        summary: true,
      });
      setLiveHistorial(page.items);
      setServerTotal(page.total);
      setServerHasMore(page.hasMore);
      setServerOffset(page.items.length);
      setVisibleCount(15);
    } catch (e) {
      console.warn('Error fetching bitacoras in HistorialView:', e);
    } finally {
      setLoading(false);
    }
  };

  const loadMoreFromServer = async () => {
    if (loadingMore || !serverHasMore) return;
    setLoadingMore(true);
    try {
      const page = await api.getBitacorasPaginated({
        fecha: dateFilter || undefined,
        colaborador: colaboradorFilter || undefined,
        requestingUserId: currentUser?.id,
        limit: PAGE_SIZE,
        offset: serverOffset,
        summary: true,
      });
      setLiveHistorial((prev) => {
        const map = new Map<number, Bitacora>();
        prev.forEach((b) => {
          if (b.id !== undefined) map.set(b.id, b);
        });
        page.items.forEach((b) => {
          if (b.id !== undefined && !map.has(b.id)) map.set(b.id, b);
        });
        return Array.from(map.values()).sort((a, b) =>
          b.fecha > a.fecha ? 1 : b.fecha < a.fecha ? -1 : (b.id || 0) - (a.id || 0)
        );
      });
      setServerTotal(page.total);
      setServerHasMore(page.hasMore);
      setServerOffset((prev) => prev + page.items.length);
      setVisibleCount((prev) => prev + 25);
    } catch (e) {
      console.warn('Error loading more bitacoras:', e);
    } finally {
      setLoadingMore(false);
    }
  };

  // Hidrata bajo demanda una bitácora resumida con HTML rico y evidencias completas
  const hydrateFullBitacora = async (item: Bitacora): Promise<Bitacora> => {
    if (!item.is_summary || !item.id) return item;
    try {
      setHydratingId(item.id);
      const full = await api.getBitacoraById(item.id);
      setLiveHistorial((prev) => prev.map((b) => (b.id === full.id ? full : b)));
      return full;
    } catch (e) {
      console.warn('Error hydrating full bitacora:', e);
      return item;
    } finally {
      setHydratingId(null);
    }
  };

  const handleInspectBitacora = async (item: Bitacora) => {
    setSelectedBitacoraForModal(item);
    if (item.is_summary && item.id) {
      const full = await hydrateFullBitacora(item);
      setSelectedBitacoraForModal((curr) => (curr && curr.id === full.id ? full : curr));
    }
  };

  const handleLoadInEditor = async (item: Bitacora) => {
    const full = await hydrateFullBitacora(item);
    onLoadBitacora(full);
  };

  useEffect(() => {
    fetchFromServer(dateFilter, colaboradorFilter);
  }, [dateFilter, colaboradorFilter, currentUser?.id]);

  // PRIVACIDAD POR ROL:
  // Si el usuario es analista (y no líder ni admin), solo puede ver su propia información
  const role = currentUser?.role || 'analista';
  const isAdmin = role === 'admin';
  const isLeader = role === 'lider' || currentUser?.is_leader || isAdmin;
  const isAnalyst = !isLeader && (role === 'analista' || role === 'operador');

  // Base list filtered by role privacy
  const roleFilteredHistorial = useMemo(() => {
    if (!currentUser) return liveHistorial;
    if (isAnalyst) {
      // Los analistas SOLO ven sus propias bitácoras
      return liveHistorial.filter(
        (b) =>
          b.user_id === currentUser.id ||
          (currentUser.full_name && b.colaborador.toLowerCase() === currentUser.full_name.toLowerCase())
      );
    }
    return liveHistorial;
  }, [liveHistorial, currentUser, isAnalyst]);

  // Distinct collaborators list (only for leaders and admins)
  const collaboratorsList = useMemo(() => {
    if (isAnalyst) return [];
    const names = new Set<string>();
    if (users) {
      users.forEach((u) => {
        if (u.full_name) names.add(u.full_name);
      });
    }
    roleFilteredHistorial.forEach((b) => {
      if (b.colaborador) names.add(b.colaborador);
    });
    return Array.from(names).sort();
  }, [roleFilteredHistorial, users, isAnalyst]);

  // Distinct recorded dates for quick jump
  const recordedDates = useMemo(() => {
    const dates = Array.from(new Set(roleFilteredHistorial.map((b) => b.fecha))).filter(Boolean);
    return dates.sort().reverse();
  }, [roleFilteredHistorial]);

  const hasActiveFilters = Boolean(searchTerm || dateFilter || colaboradorFilter);

  const clearFilters = () => {
    setSearchTerm('');
    setDateFilter('');
    setColaboradorFilter('');
  };

  const totalStagnantTasks = useMemo(() => {
    let count = 0;
    roleFilteredHistorial.forEach((b) => {
      count += (b.actividades || []).filter((a) => isActividadInactiva(a, b.fecha)).length;
    });
    return count;
  }, [roleFilteredHistorial]);

  const filtered = useMemo(() => {
    return roleFilteredHistorial.filter((b) => {
      // Filter by specific date
      if (dateFilter && b.fecha !== dateFilter) {
        return false;
      }
      // Filter by collaborator (only if leader/admin)
      if (!isAnalyst && colaboradorFilter) {
        const target = colaboradorFilter.trim().toLowerCase();
        const bColab = (b.colaborador || '').trim().toLowerCase();
        const targetUser = users?.find((u) => u.full_name?.trim().toLowerCase() === target);
        const matchesId = targetUser && b.user_id === targetUser.id;
        const matchesName = bColab === target || bColab.includes(target) || target.includes(bColab);
        if (!matchesName && !matchesId) {
          return false;
        }
      }
      // Filter by search term
      if (searchTerm) {
        const term = searchTerm.toLowerCase();
        const matchesColab = (b.colaborador || '').toLowerCase().includes(term);
        const matchesFecha = (b.fecha || '').includes(term);
        const matchesArea = (b.area || '').toLowerCase().includes(term);
        const matchesAct = (b.actividades || []).some((a) => stripHtml(a.descripcion || '').toLowerCase().includes(term));
        if (!matchesColab && !matchesFecha && !matchesArea && !matchesAct) {
          return false;
        }
      }
      // Si el filtro de actividades es 'estancadas', mostrar solo bitácoras que tengan al menos una tarea estancada
      if (filtroActividades === 'estancadas') {
        const hasStagnant = (b.actividades || []).some((a) => isActividadInactiva(a, b.fecha));
        if (!hasStagnant) {
          return false;
        }
      }
      return true;
    });
  }, [roleFilteredHistorial, dateFilter, colaboradorFilter, searchTerm, isAnalyst, users, filtroActividades]);

  return (
    <div className="space-y-4">
      {/* Alerta Destacada de Tareas Estancadas (+7 días) */}
      {totalStagnantTasks > 0 && (
        <div className="bg-gradient-to-r from-amber-500/10 via-amber-500/5 to-transparent border border-amber-500/30 rounded-2xl p-4 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs shadow-xs">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-amber-500/20 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0 border border-amber-500/30">
              <AlertTriangle className="w-4 h-4" />
            </div>
            <div>
              <span className="font-bold text-slate-800 dark:text-slate-100 text-sm">
                {totalStagnantTasks} actividad{totalStagnantTasks === 1 ? '' : 'es'} sin cambios desde hace más de 7 días
              </span>
              <p className="text-slate-500 dark:text-slate-400 text-[11px] mt-0.5">
                Se han ocultado del historial principal para mantener limpias tus jornadas pasadas. Recibirás recordatorios automáticos cada 7 días hasta que cambien de estado.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setFiltroActividades((prev) => (prev === 'estancadas' ? 'activas' : 'estancadas'))}
            className="px-3.5 py-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 font-bold transition-all cursor-pointer flex items-center gap-1.5 shadow-sm text-xs shrink-0 self-end sm:self-auto"
          >
            {filtroActividades === 'estancadas' ? 'Ver Historial Normal' : 'Revisar Tareas Estancadas'}
          </button>
        </div>
      )}

      {/* Search and filter controls bar */}
      <div className="bg-white dark:bg-[#161922] rounded-2xl border border-slate-200/80 dark:border-white/[0.07] p-4 sm:p-5 space-y-3.5 shadow-2xs transition-all duration-200">
        <div className="flex flex-col lg:flex-row items-stretch lg:items-center justify-between gap-3">
          {/* 1. Text Search Input */}
          <div className="relative flex-1 min-w-0 sm:min-w-[220px]">
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Buscar en descripción de tareas, área o palabras clave..."
              className="w-full pl-8 pr-3 py-2 bg-slate-50 dark:bg-[#1E222D] hover:bg-slate-100 dark:hover:bg-white/[0.06] text-xs text-slate-800 dark:text-slate-100 rounded-xl border border-slate-200/90 dark:border-white/[0.08] focus:border-sky-500 focus:ring-1 focus:ring-sky-500/25 outline-hidden transition-all placeholder:text-slate-400 dark:placeholder:text-slate-500"
            />
            <Search className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500 absolute left-2.5 top-2.5 pointer-events-none" />
          </div>

          {/* 2. Specific Date Picker Input */}
          <div className="flex items-center gap-2 flex-wrap sm:flex-nowrap">
            <div className="relative flex items-center flex-1 sm:flex-initial min-w-[140px]">
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className={`w-full pl-8 pr-3 py-2 text-xs font-semibold rounded-xl border transition-all cursor-pointer outline-hidden ${
                  dateFilter
                    ? 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-500/30'
                    : 'bg-slate-50 dark:bg-[#1E222D] text-slate-700 dark:text-slate-200 border-slate-200/90 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.06]'
                }`}
                title="Filtrar por fecha específica"
              />
              <Calendar className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400 absolute left-2.5 pointer-events-none" />
            </div>

            {/* Quick date presets */}
            <button
              type="button"
              onClick={() => setDateFilter(todayStr)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                dateFilter === todayStr
                  ? 'bg-sky-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-[#1E222D] text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-white/[0.08] hover:bg-slate-200 dark:hover:bg-white/[0.06]'
              }`}
            >
              Hoy
            </button>
            <button
              type="button"
              onClick={() => setDateFilter(yesterdayStr)}
              className={`px-3.5 py-2 rounded-xl text-xs font-semibold transition-all cursor-pointer ${
                dateFilter === yesterdayStr
                  ? 'bg-sky-600 text-white shadow-2xs'
                  : 'bg-slate-100 dark:bg-[#1E222D] text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-white/[0.08] hover:bg-slate-200 dark:hover:bg-white/[0.06]'
              }`}
            >
              Ayer
            </button>
          </div>

          {/* 3. Collaborator Filter Dropdown (Only visible to Leaders and Admin) */}
          {!isAnalyst && (
            <div className="relative min-w-[200px]">
              <select
                value={colaboradorFilter}
                onChange={(e) => setColaboradorFilter(e.target.value)}
                className={`w-full pl-8 pr-3 py-2 text-xs font-semibold rounded-xl border transition-all cursor-pointer outline-hidden ${
                  colaboradorFilter
                    ? 'bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-300 dark:border-sky-500/30'
                    : 'bg-slate-50 dark:bg-[#1E222D] text-slate-700 dark:text-slate-200 border-slate-200/90 dark:border-white/[0.08] hover:bg-slate-100 dark:hover:bg-white/[0.06]'
                }`}
              >
                <option value="" className="bg-white dark:bg-[#1E222D]">Todos los colaboradores</option>
                {collaboratorsList.map((name) => (
                  <option key={name} value={name} className="bg-white dark:bg-[#1E222D]">
                    {name}
                  </option>
                ))}
              </select>
              <UserIcon className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
            </div>
          )}

          {/* 3.2 Activity Stagnancy Filter */}
          <div className="relative min-w-[195px]">
            <select
              value={filtroActividades}
              onChange={(e) => setFiltroActividades(e.target.value as any)}
              className={`w-full pl-8 pr-3 py-2 text-xs font-semibold rounded-xl border transition-all cursor-pointer outline-hidden ${
                filtroActividades === 'estancadas'
                  ? 'bg-amber-50 dark:bg-amber-500/15 text-amber-700 dark:text-amber-300 border-amber-300 dark:border-amber-500/30'
                  : 'bg-slate-50 dark:bg-[#1E222D] text-slate-700 dark:text-slate-200 border-slate-200/90 dark:border-white/[0.08]'
              }`}
              title="Filtrar visibilidad de actividades en el historial"
            >
              <option value="activas" className="bg-white dark:bg-[#1E222D]">
                Ocultar inactivas (Recomendado)
              </option>
              <option value="todas" className="bg-white dark:bg-[#1E222D]">
                Mostrar todas las tareas
              </option>
              <option value="estancadas" className="bg-white dark:bg-[#1E222D]">
                Solo estancadas (+7 días)
              </option>
            </select>
            <Filter className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2.5 pointer-events-none" />
          </div>

          {/* 3.1 Refresh Button */}
          <button
            type="button"
            onClick={() => fetchFromServer(dateFilter, colaboradorFilter)}
            disabled={loading}
            className="flex items-center gap-1.5 px-3.5 py-2 bg-slate-100 dark:bg-[#1E222D] hover:bg-slate-200 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-300 border border-slate-200/80 dark:border-white/[0.08] rounded-xl text-xs font-semibold transition-all cursor-pointer shrink-0"
            title="Recargar bitácoras del servidor"
          >
            <RotateCcw className={`w-3.5 h-3.5 ${loading ? 'animate-spin text-sky-600 dark:text-sky-400' : ''}`} />
            <span>{loading ? 'Cargando...' : 'Refrescar'}</span>
          </button>

          {/* 4. Reset Filters Button */}
          {hasActiveFilters && (
            <button
              type="button"
              onClick={clearFilters}
              className="flex items-center gap-1.5 px-3.5 py-2 bg-rose-50 dark:bg-rose-950/40 hover:bg-rose-100 dark:hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 rounded-xl text-xs font-semibold transition-all cursor-pointer shrink-0"
              title="Limpiar todos los filtros activos"
            >
              <RotateCcw className="w-3.5 h-3.5" />
              <span>Limpiar filtros</span>
            </button>
          )}
        </div>

        {/* Filter status summary pills */}
        <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-white/[0.06] text-xs text-slate-500 dark:text-slate-400 flex-wrap gap-2">
          <div className="flex items-center gap-2 flex-wrap">
            <span>
              Mostrando <strong className="text-slate-800 dark:text-slate-200">{Math.min(visibleCount, filtered.length)}</strong> de{' '}
              <strong className="text-slate-800 dark:text-slate-200">
                {!hasActiveFilters && serverTotal > roleFilteredHistorial.length
                  ? serverTotal
                  : filtered.length}
              </strong>{' '}
              bitácoras
            </span>
            {dateFilter && (
              <span className="inline-flex items-center gap-1.5 bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-500/25 px-2.5 py-0.5 rounded-full text-[11px] font-semibold">
                <Calendar className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                <span>{formatDateDisplay(dateFilter)}</span>
                <button
                  type="button"
                  onClick={() => setDateFilter('')}
                  className="hover:text-rose-500 cursor-pointer ml-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {!isAnalyst && colaboradorFilter && (
              <span className="inline-flex items-center gap-1.5 bg-sky-50 dark:bg-sky-500/10 text-sky-700 dark:text-sky-300 border border-sky-200/80 dark:border-sky-500/25 px-2.5 py-0.5 rounded-full text-[11px] font-semibold">
                <UserIcon className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                <span>{colaboradorFilter}</span>
                <button
                  type="button"
                  onClick={() => setColaboradorFilter('')}
                  className="hover:text-rose-500 cursor-pointer ml-0.5"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>

          {/* Right controls: Date quick-jump + View toggle */}
          <div className="flex items-center gap-2.5 flex-wrap">
            {/* Quick jump to date with records */}
            {recordedDates.length > 0 && (
              <div className="flex items-center gap-1 text-[11px]">
                <span className="text-slate-400 dark:text-slate-500">Ir a:</span>
                <select
                  value={dateFilter}
                  onChange={(e) => setDateFilter(e.target.value)}
                  className="bg-slate-50 dark:bg-[#1E222D] text-slate-700 dark:text-slate-200 text-[11px] font-semibold rounded-xl px-2.5 py-1 border border-slate-200/90 dark:border-white/[0.08] cursor-pointer outline-hidden"
                >
                  <option value="" className="bg-white dark:bg-[#1E222D]">Seleccionar fecha...</option>
                  {recordedDates.map((d) => (
                    <option key={d} value={d} className="bg-white dark:bg-[#1E222D]">
                      {d} ({formatDateDisplay(d)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            {/* View Mode Switcher: Lista vs Tarjetas */}
            <div className="flex items-center bg-slate-100 dark:bg-[#1E222D] p-0.5 rounded-xl border border-slate-200/80 dark:border-white/[0.08]">
              <button
                type="button"
                onClick={() => setDisplayMode('list')}
                title="Vista de Lista"
                className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  displayMode === 'list'
                    ? 'bg-white dark:bg-sky-600 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <LayoutList className="w-3.5 h-3.5" />
                <span>Lista</span>
              </button>
              <button
                type="button"
                onClick={() => setDisplayMode('grid')}
                title="Vista de Cuadrícula / Tarjetas"
                className={`flex items-center gap-1.5 px-3 py-1 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                  displayMode === 'grid'
                    ? 'bg-white dark:bg-sky-600 text-slate-900 dark:text-white shadow-2xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200'
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Tarjetas</span>
              </button>
            </div>
          </div>
        </div>
      </div>

      {filtered.length === 0 ? (
        <EmptyState
          icon={Calendar}
          title="No se encontraron bitácoras"
          description="No hay registros guardados que coincidan con la fecha o el término de búsqueda seleccionado."
          actionText={hasActiveFilters ? 'Limpiar Filtros' : undefined}
          onAction={hasActiveFilters ? clearFilters : undefined}
        />
      ) : displayMode === 'list' ? (
        /* VISTA DE LISTA MODERNA (TABLE / LIST VIEW) */
        <div className="bg-white dark:bg-[#161922] rounded-2xl border border-slate-200/80 dark:border-white/[0.07] shadow-2xs overflow-hidden transition-all duration-200">
          {/* Table Header (Desktop) */}
          <div className="hidden lg:grid grid-cols-12 gap-3 px-6 py-3 bg-slate-50/70 dark:bg-[#1E222D]/60 border-b border-slate-100 dark:border-white/[0.06] text-[11px] font-bold text-slate-400 uppercase tracking-wider">
            <div className="col-span-2">Fecha</div>
            <div className="col-span-3">Colaborador / Área</div>
            <div className="col-span-2">Actividades & Tiempo</div>
            <div className="col-span-3">Tareas Registradas</div>
            <div className="col-span-1 text-center">Estado</div>
            <div className="col-span-1 text-right">Acciones</div>
          </div>

          {/* Table Rows */}
          <div className="divide-y divide-slate-100 dark:divide-white/[0.05]">
            {filtered.slice(0, visibleCount).map((item, idx) => {
              const totalMin = item.actividades.reduce(
                (sum, a) => sum + (Number(a.duracion_min) || 0),
                0
              );

              return (
                <div
                  key={item.id || idx}
                  onClick={() => handleInspectBitacora(item)}
                  className="group px-5 py-4 hover:bg-slate-50/80 dark:hover:bg-white/[0.025] transition-colors cursor-pointer"
                >
                  {/* Desktop Row Layout */}
                  <div className="hidden lg:grid grid-cols-12 gap-3 items-center">
                    {/* Col 1: Fecha */}
                    <div className="col-span-2 flex items-center gap-2.5">
                      <div className="w-9 h-9 rounded-xl bg-slate-100 dark:bg-white/[0.05] text-slate-600 dark:text-slate-300 border border-slate-200/70 dark:border-white/[0.08] flex items-center justify-center shrink-0">
                        <Calendar className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                      </div>
                      <div>
                        <div className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          {formatDateDisplay(item.fecha)}
                        </div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 capitalize">
                          {new Date(`${item.fecha}T12:00:00`).toLocaleDateString('es-ES', { weekday: 'short' })}
                        </div>
                      </div>
                    </div>

                    {/* Col 2: Colaborador / Área */}
                    <div className="col-span-3 flex items-center gap-2.5">
                      <div className="w-8 h-8 rounded-full bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 font-bold text-xs flex items-center justify-center border border-slate-200/80 dark:border-white/[0.08] shrink-0">
                        {item.colaborador.charAt(0)}
                      </div>
                      <div className="truncate">
                        <div className="text-xs font-bold text-slate-800 dark:text-slate-200 truncate group-hover:text-sky-600 dark:group-hover:text-sky-400 transition-colors">
                          {item.colaborador}
                        </div>
                        <div className="text-[10px] text-slate-400 dark:text-slate-500 flex items-center gap-1">
                          <Building2 className="w-3 h-3" />
                          <span>{item.area}</span>
                        </div>
                      </div>
                    </div>

                    {/* Col 3: Actividades & Tiempo */}
                    <div className="col-span-2">
                      <div className="inline-flex items-center gap-1.5 text-slate-800 dark:text-slate-200 text-xs font-semibold">
                        <Clock className="w-3.5 h-3.5 text-sky-600 dark:text-sky-400" />
                        <span>{formatDuration(totalMin)}</span>
                      </div>
                      <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-0.5">
                        {item.actividades.length} {item.actividades.length === 1 ? 'actividad' : 'actividades'}
                      </div>
                    </div>

                    {/* Col 4: Tareas Registradas */}
                    <div className="col-span-3 pr-2 min-w-0 overflow-hidden">
                      <div className="space-y-1">
                        {(() => {
                          const actsToShow = (item.actividades || []).filter((act) => {
                            if (filtroActividades === 'todas') return true;
                            if (filtroActividades === 'estancadas') return isActividadInactiva(act, item.fecha);
                            return !isActividadInactiva(act, item.fecha);
                          });
                          const hiddenCount = (item.actividades || []).length - actsToShow.length;

                          if (actsToShow.length === 0) {
                            return (
                              <div className="text-xs text-slate-400 dark:text-slate-500 italic flex items-center gap-1.5 flex-wrap">
                                <span>Sin actividades activas</span>
                                {hiddenCount > 0 && (
                                  <span className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60 font-semibold">
                                    ({hiddenCount} inactiva{hiddenCount > 1 ? 's' : ''} oculta{hiddenCount > 1 ? 's' : ''})
                                  </span>
                                )}
                              </div>
                            );
                          }

                          return (
                            <>
                              {actsToShow.slice(0, 2).map((act, aIdx) => (
                                <div key={aIdx} className="text-xs text-slate-600 dark:text-slate-300 truncate flex items-center gap-1.5">
                                  <span className="w-1.5 h-1.5 rounded-full bg-slate-400 dark:bg-slate-500 shrink-0" />
                                  <span className="truncate">{stripHtml(act.descripcion)}</span>
                                </div>
                              ))}
                              <div className="flex items-center gap-2 flex-wrap pt-0.5">
                                {actsToShow.length > 2 && (
                                  <span className="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                                    +{actsToShow.length - 2} tareas más...
                                  </span>
                                )}
                                {hiddenCount > 0 && (
                                  <span className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60 font-semibold">
                                    +{hiddenCount} inactiva{hiddenCount > 1 ? 's' : ''} oculta{hiddenCount > 1 ? 's' : ''}
                                  </span>
                                )}
                              </div>
                            </>
                          );
                        })()}
                      </div>
                    </div>

                    {/* Col 5: Estado */}
                    <div className="col-span-1 text-center">
                      <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/20">
                        {item.estado || 'Generada'}
                      </span>
                    </div>

                    {/* Col 6: Acciones */}
                    <div className="col-span-1 flex items-center justify-end gap-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleInspectBitacora(item);
                        }}
                        title="Ver Resumen Completo"
                        className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer"
                      >
                        <Eye className="w-4 h-4" />
                      </button>

                      <button
                        type="button"
                        disabled={hydratingId === item.id}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleLoadInEditor(item);
                        }}
                        title="Cargar y Continuar en esta Bitácora"
                        className="p-1.5 text-slate-500 dark:text-slate-400 hover:text-sky-600 dark:hover:text-sky-400 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer disabled:opacity-50"
                      >
                        <RotateCcw className={`w-4 h-4 ${hydratingId === item.id ? 'animate-spin text-sky-500' : ''}`} />
                      </button>

                      {item.id && (isAdmin || item.user_id === currentUser?.id) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            void handleDeleteRow(item.id as number);
                          }}
                          title="Eliminar registro"
                          className="p-2 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-full transition-colors cursor-pointer"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Mobile / Tablet Compact Layout */}
                  <div className="lg:hidden flex flex-col gap-2.5">
                    <div className="flex items-center justify-between">
                      <div className="flex items-center gap-2">
                        <Calendar className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                        <span className="text-xs font-bold text-slate-900 dark:text-slate-100">
                          {formatDateDisplay(item.fecha)}
                        </span>
                      </div>
                      <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/20">
                        {item.estado || 'Generada'}
                      </span>
                    </div>

                    <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300">
                      <div className="flex items-center gap-2 min-w-0">
                        <div className="w-6 h-6 rounded-full bg-slate-100 dark:bg-white/[0.06] text-slate-700 dark:text-slate-200 font-bold text-[10px] flex items-center justify-center shrink-0">
                          {item.colaborador.charAt(0)}
                        </div>
                        <span className="font-semibold text-slate-800 dark:text-slate-200 truncate">{item.colaborador}</span>
                        <span className="text-slate-400 dark:text-slate-500 shrink-0">• {item.area}</span>
                      </div>
                      <div className="flex items-center gap-1 font-bold text-slate-700 dark:text-slate-300 bg-slate-100 dark:bg-[#1E222D] px-2 py-0.5 rounded-full text-[11px] shrink-0">
                        <Clock className="w-3 h-3 text-sky-600 dark:text-sky-400" />
                        <span>{formatDuration(totalMin)}</span>
                      </div>
                    </div>

                    {item.actividades.length > 0 && (
                      <div className="text-[11px] text-slate-600 dark:text-slate-300 truncate bg-slate-50 dark:bg-[#1E222D]/60 p-2 rounded-xl border border-slate-100 dark:border-white/[0.06]">
                        <span className="text-sky-600 dark:text-sky-400 font-bold">• </span>
                        {stripHtml(item.actividades[0].descripcion)}
                        {item.actividades.length > 1 && ` (+${item.actividades.length - 1} más)`}
                      </div>
                    )}

                    <div className="flex items-center justify-between pt-2 border-t border-slate-100 dark:border-white/[0.06]">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleInspectBitacora(item);
                        }}
                        className="flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 bg-slate-100 dark:bg-[#1E222D] hover:bg-sky-50 dark:hover:bg-sky-500/10 px-3.5 py-2 min-h-[40px] rounded-xl cursor-pointer transition-colors"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Ver Resumen</span>
                      </button>

                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={hydratingId === item.id}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleLoadInEditor(item);
                          }}
                          className="flex items-center gap-1 text-xs font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-500/10 hover:bg-sky-100 dark:hover:bg-sky-500/20 px-3.5 py-2 min-h-[40px] rounded-xl cursor-pointer transition-colors disabled:opacity-50"
                        >
                          <RotateCcw className={`w-3.5 h-3.5 ${hydratingId === item.id ? 'animate-spin' : ''}`} />
                          <span>Cargar</span>
                        </button>
                        {item.id && (isAdmin || item.user_id === currentUser?.id) && (
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              void handleDeleteRow(item.id as number);
                            }}
                            className="p-2 min-w-[40px] min-h-[40px] flex items-center justify-center text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/40 rounded-xl cursor-pointer transition-colors"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        /* VISTA DE CUADRÍCULA / TARJETAS (GRID VIEW) */
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {filtered.slice(0, visibleCount).map((item, idx) => {
            const totalMin = item.actividades.reduce(
              (sum, a) => sum + (Number(a.duracion_min) || 0),
              0
            );

            return (
              <div
                key={item.id || idx}
                onClick={() => handleInspectBitacora(item)}
                className="group relative bg-white dark:bg-[#161922] rounded-2xl border border-slate-200/80 dark:border-white/[0.07] p-5 hover:border-sky-300 dark:hover:border-sky-500/35 hover:shadow-sm transition-all flex flex-col justify-between cursor-pointer"
              >
                <div>
                  {/* Top metadata */}
                  <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100 dark:border-white/[0.06] mb-3">
                    <div className="flex items-center gap-2">
                      <Calendar className="w-4 h-4 text-sky-600 dark:text-sky-400" />
                      <span className="text-xs sm:text-sm font-bold text-slate-900 dark:text-slate-100">
                        {formatDateDisplay(item.fecha)}
                      </span>
                    </div>
                    <span className="text-[10px] font-semibold px-2.5 py-0.5 rounded-md bg-emerald-50 dark:bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border border-emerald-200/80 dark:border-emerald-500/20">
                      {item.estado || 'Generada'}
                    </span>
                  </div>

                  <div className="space-y-1.5 text-xs text-slate-600 dark:text-slate-300 mb-4">
                    <div className="flex items-center gap-2">
                      <UserIcon className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                      <span className="font-semibold text-slate-800 dark:text-slate-200">{item.colaborador}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Building2 className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                      <span>{item.area}</span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Clock className="w-3.5 h-3.5 text-slate-400 dark:text-slate-500" />
                      <span>
                        {item.actividades.length} actividades •{' '}
                        <strong className="text-slate-800 dark:text-slate-200">{formatDuration(totalMin)}</strong>
                      </span>
                    </div>
                  </div>

                  {/* Actividades preview */}
                  <div className="bg-slate-50/80 dark:bg-[#1E222D]/70 rounded-xl p-3 mb-4 space-y-1.5 max-h-36 overflow-y-auto border border-slate-200/60 dark:border-white/[0.06]">
                    {(() => {
                      const actsToShow = (item.actividades || []).filter((act) => {
                        if (filtroActividades === 'todas') return true;
                        if (filtroActividades === 'estancadas') return isActividadInactiva(act, item.fecha);
                        return !isActividadInactiva(act, item.fecha);
                      });
                      const hiddenCount = (item.actividades || []).length - actsToShow.length;

                      if (actsToShow.length === 0) {
                        return (
                          <div className="text-xs text-slate-400 dark:text-slate-500 italic flex items-center gap-1.5 flex-wrap">
                            <span>Sin actividades activas</span>
                            {hiddenCount > 0 && (
                              <span className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60 font-semibold">
                                ({hiddenCount} inactiva{hiddenCount > 1 ? 's' : ''} oculta{hiddenCount > 1 ? 's' : ''})
                              </span>
                            )}
                          </div>
                        );
                      }

                      return (
                        <>
                          {actsToShow.slice(0, 3).map((act, aIdx) => (
                            <div key={aIdx} className="text-[11px] text-slate-700 dark:text-slate-300 flex items-start gap-1.5">
                              <span className="text-slate-400 font-bold">•</span>
                              <span className="truncate flex-1">{stripHtml(act.descripcion)}</span>
                            </div>
                          ))}
                          <div className="flex items-center gap-2 flex-wrap pt-1">
                            {actsToShow.length > 3 && (
                              <span className="text-[10px] text-sky-600 dark:text-sky-400 font-semibold">
                                +{actsToShow.length - 3} actividades más...
                              </span>
                            )}
                            {hiddenCount > 0 && (
                              <span className="text-[10px] text-amber-600 dark:text-amber-400 bg-amber-50 dark:bg-amber-950/40 px-2 py-0.5 rounded-full border border-amber-200 dark:border-amber-800/60 font-semibold">
                                +{hiddenCount} inactiva{hiddenCount > 1 ? 's' : ''} oculta{hiddenCount > 1 ? 's' : ''}
                              </span>
                            )}
                          </div>
                        </>
                      );
                    })()}
                  </div>
                </div>

                {/* Bottom Actions */}
                <div className="flex items-center justify-between pt-3 border-t border-slate-100 dark:border-white/[0.06] mt-auto">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleInspectBitacora(item);
                      }}
                      className="min-h-[40px] sm:min-h-0 flex items-center gap-1.5 text-xs font-semibold text-slate-700 dark:text-slate-300 hover:text-sky-600 dark:hover:text-sky-400 bg-slate-100 dark:bg-[#1E222D] hover:bg-sky-50 dark:hover:bg-sky-500/10 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-white/[0.08] transition-colors cursor-pointer"
                    >
                      <Eye className="w-3.5 h-3.5 text-slate-400" />
                      <span>Ver Resumen</span>
                    </button>

                    <button
                      type="button"
                      disabled={hydratingId === item.id}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleLoadInEditor(item);
                      }}
                      className="min-h-[40px] sm:min-h-0 flex items-center gap-1 text-xs font-semibold text-sky-700 dark:text-sky-300 bg-sky-50 dark:bg-sky-500/10 hover:bg-sky-100 dark:hover:bg-sky-500/20 px-3 py-1.5 rounded-lg border border-sky-200/80 dark:border-sky-500/25 transition-colors cursor-pointer disabled:opacity-50"
                    >
                      <RotateCcw className={`w-3.5 h-3.5 ${hydratingId === item.id ? 'animate-spin' : ''}`} />
                      <span>Cargar</span>
                    </button>
                  </div>

                  {/* Delete button: Only allow if admin or owner */}
                  {item.id && (isAdmin || item.user_id === currentUser?.id) && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        void handleDeleteRow(item.id as number);
                      }}
                      title="Eliminar registro"
                      className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 flex items-center justify-center p-1.5 text-slate-400 dark:text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/30 rounded-lg transition-colors cursor-pointer"
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Botones de Paginación Progresiva Local y Paginación del Servidor */}
      {(filtered.length > visibleCount || serverHasMore) && (
        <div className="flex flex-col items-center justify-center pt-2 pb-4 gap-2">
          <div className="flex flex-wrap items-center justify-center gap-2.5">
            {filtered.length > visibleCount && (
              <button
                type="button"
                onClick={() => setVisibleCount((prev) => prev + 20)}
                className="px-5 py-2.5 rounded-xl bg-white dark:bg-[#161922] hover:bg-slate-50 dark:hover:bg-[#1E222D] text-xs font-semibold text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-white/[0.08] shadow-2xs transition-all cursor-pointer min-h-[40px]"
              >
                Mostrar más registros ({filtered.length - visibleCount} en pantalla)
              </button>
            )}

            {serverHasMore && (
              <button
                type="button"
                disabled={loadingMore}
                onClick={loadMoreFromServer}
                className="px-5 py-2.5 rounded-xl bg-sky-600 hover:bg-sky-700 text-xs font-semibold text-white shadow-2xs transition-all cursor-pointer min-h-[40px] disabled:opacity-60 flex items-center gap-1.5"
              >
                <RotateCcw className={`w-3.5 h-3.5 ${loadingMore ? 'animate-spin' : ''}`} />
                <span>
                  {loadingMore
                    ? 'Cargando anteriores...'
                    : `Cargar bitácoras anteriores (${Math.max(0, serverTotal - liveHistorial.length)} restantes)`}
                </span>
              </button>
            )}
          </div>
          <span className="text-[11px] text-slate-400">
            Mostrando {Math.min(visibleCount, filtered.length)} de{' '}
            {!hasActiveFilters && serverTotal > filtered.length ? serverTotal : filtered.length} bitácoras
          </span>
        </div>
      )}

      {/* Historial Resumen Detailed Modal */}
      <HistorialResumenModal
        isOpen={Boolean(selectedBitacoraForModal)}
        onClose={() => setSelectedBitacoraForModal(null)}
        bitacora={selectedBitacoraForModal}
        onLoadInEditor={handleLoadInEditor}
        currentUser={currentUser}
        users={users}
      />
    </div>
  );
};
