import React, { useState, useEffect, useCallback, lazy, Suspense } from 'react';
import { X, CheckCircle2 } from 'lucide-react';

import { Sidebar } from './components/Sidebar';
import { ActividadesLista } from './components/ActividadesLista';
import { CierreJornada } from './components/CierreJornada';
import { ResumenPreview } from './components/ResumenPreview';
import { SummaryDrawer } from './components/SummaryDrawer';
// Vistas pesadas cargadas bajo demanda (code-splitting) para acelerar la carga inicial
const KanbanBoard = lazy(() => import('./components/KanbanBoard').then((m) => ({ default: m.KanbanBoard })));
const HistorialView = lazy(() => import('./components/HistorialView').then((m) => ({ default: m.HistorialView })));
const DashboardView = lazy(() => import('./components/DashboardView').then((m) => ({ default: m.DashboardView })));
const TeamSupervisionView = lazy(() => import('./components/TeamSupervisionView').then((m) => ({ default: m.TeamSupervisionView })));
const UserManagementView = lazy(() => import('./components/UserManagementView').then((m) => ({ default: m.UserManagementView })));
const BuzonView = lazy(() => import('./components/BuzonView').then((m) => ({ default: m.BuzonView })));
const VaultView = lazy(() => import('./components/VaultView').then((m) => ({ default: m.VaultView })));
const ManualView = lazy(() => import('./components/ManualView').then((m) => ({ default: m.ManualView })));
const NotasView = lazy(() => import('./components/notas/NotasView').then((m) => ({ default: m.NotasView })));
const NotaContextDrawer = lazy(() => import('./components/notas/NotaContextDrawer').then((m) => ({ default: m.NotaContextDrawer })));
const NotaModal = lazy(() => import('./components/notas/NotaModal').then((m) => ({ default: m.NotaModal })));
const MoverActividadANotaModal = lazy(() =>
  import('./components/notas/MoverActividadANotaModal').then((m) => ({ default: m.MoverActividadANotaModal }))
);
const ActividadModal = lazy(() => import('./components/ActividadModal').then((m) => ({ default: m.ActividadModal })));
const WhatsAppShareModal = lazy(() => import('./components/WhatsAppShareModal').then((m) => ({ default: m.WhatsAppShareModal })));
const UserProfileModal = lazy(() => import('./components/UserProfileModal').then((m) => ({ default: m.UserProfileModal })));
const HelpGuideModal = lazy(() => import('./components/HelpGuideModal').then((m) => ({ default: m.HelpGuideModal })));
const PapeleraModal = lazy(() => import('./components/PapeleraModal').then((m) => ({ default: m.PapeleraModal })));
const NotificationsModal = lazy(() => import('./components/NotificationsModal').then((m) => ({ default: m.NotificationsModal })));
const ErrorReportModal = lazy(() => import('./components/ErrorReportModal').then((m) => ({ default: m.ErrorReportModal })));
import { LoginPage } from './components/LoginPage';
import { BottomNav } from './components/BottomNav';
import { TopHeader } from './components/TopHeader';
import { ToastContainer, ToastMessage, ToastType } from './components/Toast';
import { Bitacora, Actividad, EstadoActividad, ViewMode, User, Team, SystemSettings, SystemNotification, Nota, ChecklistItemNota, NotaPrefillActividad } from './types';
import type { MoverActividadANotaPayload } from './components/notas/MoverActividadANotaModal';
import { buildPrefillFromNota } from './components/notas/notaStyles';
import { defaultBitacora } from './utils/initialData';
import { api, getAuthToken } from './services/api';
import { getTodayLocalDateStr, recalculateActivitiesNetDurations, calculateHoraFin } from './utils/formatters';
import { confirmDialog, DialogHost } from './components/DialogHost';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ForcePasswordChangeModal } from './components/ForcePasswordChangeModal';
import { safeSetItem, pruneOldBitacoraDrafts } from './utils/safeStorage';
import {
  getDraftKey,
  getBitacoraSignature,
  isPersistedId,
  mergeSavedBitacora,
  reconcileDraftWithServer,
  isClosedEstado,
  getBestLocalDraft,
} from './utils/bitacoraSync';
import {
  getInitialViewFromUrl,
  getInitialDateFromUrl,
  useUrlNavigation,
} from './hooks/useUrlNavigation';
import { useModalBehavior } from './hooks/useModalBehavior';

export function App() {
  const [viewMode, setViewMode] = useState<ViewMode>(() => getInitialViewFromUrl('lista'));
  const [systemSettings, setSystemSettings] = useState<SystemSettings | null>(null);
  // Aviso para la pantalla de login (sesión expirada / actualización de seguridad)
  const [sessionNotice, setSessionNotice] = useState<string | null>(() =>
    localStorage.getItem('auth_user') && !getAuthToken()
      ? 'Actualizamos la seguridad del sistema. Inicia sesión nuevamente: tus borradores locales están a salvo.'
      : null
  );
  const [currentUser, setCurrentUser] = useState<User | null>(() => {
    const saved = localStorage.getItem('auth_user');
    // Sin token de sesión válido no hay sesión: se exige iniciar sesión (los borradores se conservan)
    if (saved && !getAuthToken()) {
      localStorage.removeItem('auth_user');
      return null;
    }
    return saved ? JSON.parse(saved) : null;
  });

  const [autoSaveStatus, setAutoSaveStatus] = useState<'idle' | 'saving' | 'saved' | 'error'>('idle');
  const [lastSavedTime, setLastSavedTime] = useState<Date | null>(null);
  const lastSavedSignature = React.useRef<string>('');
  const isSwitchingDateRef = React.useRef<boolean>(false);
  // IDs de actividades eliminadas localmente cuya eliminación aún no se confirmó en el servidor
  const pendingDeletedIds = React.useRef<Set<string>>(new Set());
  const [syncNudge, setSyncNudge] = useState(0);

  const [bitacora, setBitacora] = useState<Bitacora>(() => {
    const initialDateStr = getInitialDateFromUrl(getTodayLocalDateStr());
    const savedUser = localStorage.getItem('auth_user') ? JSON.parse(localStorage.getItem('auth_user')!) : null;
    const userUid = savedUser?.id;

    const bestDraft = getBestLocalDraft(userUid, initialDateStr, savedUser?.full_name);
    if (bestDraft) {
      return bestDraft;
    }

    return {
      ...defaultBitacora,
      fecha: initialDateStr,
      colaborador: savedUser?.full_name || '',
      user_id: savedUser?.id,
      area: savedUser?.team_name || 'Sistemas',
      actividades: [],
    };
  });

  const [users, setUsers] = useState<User[]>([]);
  const [teams, setTeams] = useState<Team[]>([]);
  const [historial, setHistorial] = useState<Bitacora[]>([]);
  const [isGenerated, setIsGenerated] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [helpModalOpen, setHelpModalOpen] = useState(false);
  const [whatsAppModalOpen, setWhatsAppModalOpen] = useState(false);
  const [userProfileModalOpen, setUserProfileModalOpen] = useState(false);
  const [papeleraModalOpen, setPapeleraModalOpen] = useState(false);
  const [papeleraCount, setPapeleraCount] = useState(0);
  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const [delegatedTargets, setDelegatedTargets] = useState<User[]>([]);
  const [activeProxyUser, setActiveProxyUser] = useState<User | null>(null);
  const [notificationsModalOpen, setNotificationsModalOpen] = useState(false);
  const [errorReportModalOpen, setErrorReportModalOpen] = useState(false);
  const [quickCierreModalOpen, setQuickCierreModalOpen] = useState(false);
  const [noteDrawer, setNoteDrawer] = useState<{ open: boolean; mode: 'quick-create' | 'inspect'; notaId?: number | null }>({
    open: false,
    mode: 'quick-create',
    notaId: null,
  });
  const [fullNotaModalOpen, setFullNotaModalOpen] = useState(false);
  const [editingFullNota, setEditingFullNota] = useState<Nota | null>(null);
  const [convertNotaPrefill, setConvertNotaPrefill] = useState<NotaPrefillActividad | null>(null);
  const [moveToNotaTarget, setMoveToNotaTarget] = useState<{ actividad: Actividad; index: number } | null>(null);
  const [notasHoy, setNotasHoy] = useState<Nota[]>([]);
  const headerSaveTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const switchSeqRef = React.useRef(0);
  const latestBitacoraRef = React.useRef<Bitacora>(bitacora);
  latestBitacoraRef.current = bitacora;

  const clearHeaderSaveTimer = useCallback(() => {
    if (headerSaveTimerRef.current) {
      clearTimeout(headerSaveTimerRef.current);
      headerSaveTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    return () => clearHeaderSaveTimer();
  }, [clearHeaderSaveTimer]);
  useModalBehavior(quickCierreModalOpen, () => setQuickCierreModalOpen(false));
  const [lastSyncErrorMessage, setLastSyncErrorMessage] = useState<string | null>(null);
  const [notifications, setNotifications] = useState<SystemNotification[]>(() => {
    try {
      const saved = localStorage.getItem('system_notifications_history');
      if (saved) return JSON.parse(saved);
    } catch (e) {}
    return [
      {
        id: 'init-notif',
        title: 'Centro de Notificaciones Activo',
        message: 'Tus actividades guardadas, sincronizaciones y eventos aparecerán registrados aquí.',
        timestamp: new Date().toISOString(),
        read: false,
        type: 'info',
        category: 'sistema',
      },
    ];
  });

  const addNotification = useCallback(
    (
      title: string,
      message: string,
      type: SystemNotification['type'] = 'info',
      category?: SystemNotification['category']
    ) => {
      const newNotif: SystemNotification = {
        id: `notif-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
        title,
        message,
        timestamp: new Date().toISOString(),
        read: false,
        type,
        category,
      };
      setNotifications((prev) => {
        const updated = [newNotif, ...prev.slice(0, 49)];
        localStorage.setItem('system_notifications_history', JSON.stringify(updated));
        return updated;
      });
    },
    []
  );

  const handleMarkNotificationAsRead = (id: string) => {
    setNotifications((prev) => {
      const updated = prev.map((n) => (n.id === id ? { ...n, read: true } : n));
      localStorage.setItem('system_notifications_history', JSON.stringify(updated));
      return updated;
    });
    const numId = parseInt(id, 10);
    if (!isNaN(numId)) {
      api.markNotificationRead(numId).catch(console.warn);
    }
  };

  const handleMarkAllNotificationsAsRead = () => {
    setNotifications((prev) => {
      const updated = prev.map((n) => ({ ...n, read: true }));
      localStorage.setItem('system_notifications_history', JSON.stringify(updated));
      return updated;
    });
    if (currentUser?.id) {
      api.markAllNotificationsRead(currentUser.id).catch(console.warn);
    }
  };

  const handleClearAllNotifications = () => {
    setNotifications([]);
    localStorage.removeItem('system_notifications_history');
    if (currentUser?.id) {
      api.clearNotifications(currentUser.id).catch(console.warn);
    }
  };

  const handleRemoveNotification = (id: string) => {
    setNotifications((prev) => {
      const updated = prev.filter((n) => n.id !== id);
      localStorage.setItem('system_notifications_history', JSON.stringify(updated));
      return updated;
    });
    const numId = parseInt(id, 10);
    if (!isNaN(numId)) {
      api.markNotificationRead(numId).catch(console.warn);
    }
  };

  const showToast = useCallback((type: ToastType, message: string, title?: string) => {
    const id = Date.now().toString() + Math.random().toString(36).substring(2, 6);
    setToasts((prev) => [...prev.slice(-2), { id, type, message, title }]);

    // Registrar en el Centro de Notificaciones de la campana
    const notifTitle =
      title ||
      (type === 'success' ? 'Operación exitosa' : type === 'error' ? 'Aviso del sistema' : 'Notificación');
    addNotification(notifTitle, message, type);
  }, [addNotification]);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const refreshPapeleraCount = async () => {
    if (!currentUser) return;
    try {
      const res = await api.getPapelera(currentUser.id, currentUser.id);
      setPapeleraCount(res.total || 0);
    } catch (e) {
      console.warn('Error loading papelera count:', e);
    }
  };

  const refreshNotasHoy = useCallback(
    async (targetFecha?: string) => {
      if (!currentUser?.id) return;
      const f = targetFecha || bitacora.fecha || getTodayLocalDateStr();
      try {
        const res = await api.getNotas({ fecha_recordatorio: f, estado: 'activas_y_ejecucion', limit: 15 });
        setNotasHoy(res.items || []);
      } catch {
        setNotasHoy([]);
      }
    },
    [currentUser?.id, bitacora.fecha]
  );

  useEffect(() => {
    if (currentUser?.id) {
      refreshNotasHoy(bitacora.fecha);
    } else {
      setNotasHoy([]);
    }
  }, [currentUser?.id, bitacora.fecha, refreshNotasHoy]);

  // Atajo global Alt+N para captura rápida de nota
  useEffect(() => {
    if (!currentUser?.id) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.altKey && !e.ctrlKey && !e.metaKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        setNoteDrawer({ open: true, mode: 'quick-create', notaId: null });
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [currentUser?.id]);

  const handleOpenConvertNotaModal = (nota: Nota, checklistItem?: ChecklistItemNota) => {
    setConvertNotaPrefill(buildPrefillFromNota(nota, checklistItem));
  };

  const handleConvertNotaSave = async (actData: Actividad) => {
    if (!convertNotaPrefill) return;
    const effectiveUser = activeProxyUser || currentUser;
    const targetFecha = bitacora.fecha || getTodayLocalDateStr();
    try {
      setAutoSaveStatus('saving');
      const res = await api.convertirNotaEnActividad(convertNotaPrefill.notaId, {
        fecha: targetFecha,
        target_user_id: effectiveUser?.id,
        checklist_item_id: convertNotaPrefill.checklistItemId || undefined,
        descripcion: actData.descripcion,
        para_cliente: actData.para_cliente,
        tipo_trabajo: actData.tipo_trabajo,
        estado: actData.estado,
        hora_inicio: actData.hora_inicio,
        hora_fin: actData.hora_fin,
        duracion_min: actData.duracion_min,
        comentarios: actData.comentarios,
        evidencias: actData.evidencias,
      });
      if (res.bitacora_actividades && targetFecha === bitacora.fecha) {
        const colab = effectiveUser?.full_name || bitacora.colaborador;
        const uid = effectiveUser?.id;
        setBitacora((prev) => {
          if (prev.fecha !== targetFecha) return prev;
          if (uid && prev.user_id && prev.user_id !== uid) return prev;
          const synced: Bitacora = {
            ...prev,
            id: res.bitacora_id || prev.id,
            tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
            actividades: res.bitacora_actividades,
          };
          if (uid && !headerSaveTimerRef.current) lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
          return synced;
        });
      }
      setAutoSaveStatus('saved');
      setLastSavedTime(new Date());
      setConvertNotaPrefill(null);
      refreshNotasHoy(targetFecha);
      showToast('success', 'Actividad creada y vinculada a la nota', 'Conversión completada');
    } catch (err: any) {
      setAutoSaveStatus('error');
      showToast('error', err?.message || 'No se pudo convertir la nota en actividad');
    }
  };

  const handleOpenMoveToNota = (actividad: Actividad, index: number) => {
    if (!isPersistedId(actividad.id)) {
      showToast('info', 'Espera un momento a que se guarde la actividad antes de moverla a Notas');
      return;
    }
    setMoveToNotaTarget({ actividad, index });
  };

  const handleConfirmMoveToNota = async (payload: MoverActividadANotaPayload) => {
    if (!moveToNotaTarget || !isPersistedId(moveToNotaTarget.actividad.id)) return;
    const effectiveUser = activeProxyUser || currentUser;
    const targetFecha = bitacora.fecha || getTodayLocalDateStr();
    const actId = Number(moveToNotaTarget.actividad.id);
    try {
      setAutoSaveStatus('saving');
      const res = await api.convertirActividadANota(actId, payload);
      if (res.bitacora_actividades && targetFecha === bitacora.fecha) {
        const colab = effectiveUser?.full_name || bitacora.colaborador;
        const uid = effectiveUser?.id;
        setBitacora((prev) => {
          if (prev.fecha !== targetFecha) return prev;
          if (uid && prev.user_id && prev.user_id !== uid) return prev;
          const synced: Bitacora = {
            ...prev,
            id: res.bitacora_id || prev.id,
            tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
            actividades: res.bitacora_actividades,
          };
          if (uid && !headerSaveTimerRef.current) lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
          return synced;
        });
      }
      setAutoSaveStatus('saved');
      setLastSavedTime(new Date());
      setMoveToNotaTarget(null);
      refreshNotasHoy(targetFecha);
      if (res.accion_aplicada === 'retirada') {
        refreshPapeleraCount();
        showToast('success', 'Actividad movida a Notas y retirada de hoy (no se arrastrará mañana)');
      } else {
        showToast('success', 'Nota creada y vinculada. Se pausó el arrastre automático de esta actividad');
      }
    } catch (err: any) {
      setAutoSaveStatus('error');
      throw err;
    }
  };


  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() => {
    const saved = localStorage.getItem('sidebar_collapsed');
    if (saved !== null) {
      try {
        return JSON.parse(saved);
      } catch (e) {}
    }
    return false;
  });

  const [isDark, setIsDark] = useState<boolean>(() => {
    const saved = localStorage.getItem('bitacora_theme');
    if (saved !== null) {
      return saved === 'dark';
    }
    return window.matchMedia('(prefers-color-scheme: dark)').matches;
  });

  useEffect(() => {
    localStorage.setItem('sidebar_collapsed', JSON.stringify(sidebarCollapsed));
  }, [sidebarCollapsed]);

  useEffect(() => {
    localStorage.setItem('bitacora_theme', isDark ? 'dark' : 'light');
    if (isDark) {
      document.documentElement.classList.add('dark');
      document.body.classList.add('dark');
    } else {
      document.documentElement.classList.remove('dark');
      document.body.classList.remove('dark');
    }
  }, [isDark]);

  const toggleTheme = () => setIsDark((prev) => !prev);

  // Restrict views based on role
  const role = currentUser?.role || 'analista';
  const isAdmin = role === 'admin';
  const isLider = role === 'lider' || currentUser?.is_leader || isAdmin;

  useEffect(() => {
    // If analista tries to access admin/leader-only view, redirect to lista
    if (!isAdmin && viewMode === 'gestion') {
      setViewMode('lista');
    } else if (!isLider && viewMode === 'equipo') {
      setViewMode('lista');
    }
  }, [role, viewMode, isAdmin, isLider]);

  // Sync user state
  useEffect(() => {
    if (currentUser) {
      localStorage.setItem('auth_user', JSON.stringify(currentUser));
      // Asignar colaborador y usuario si aún no están asignados en la bitácora activa
      setBitacora((prev) => {
        if (!prev.colaborador || prev.colaborador === '') {
          return {
            ...prev,
            colaborador: currentUser.full_name,
            user_id: currentUser.id,
            area: currentUser.team_name || prev.area || 'Sistemas',
          };
        }
        return prev;
      });
    } else {
      localStorage.removeItem('auth_user');
    }
  }, [currentUser]);

  const applyClosedLineageToHistorial = useCallback((closedIds?: number[]) => {
    if (!closedIds || closedIds.length === 0) return;
    const idSet = new Set(closedIds.map((x) => Number(x)));
    setHistorial((prev) =>
      prev.map((b) => {
        if (!b.actividades?.some((a) => a.id !== undefined && idSet.has(Number(a.id)) && a.estado !== 'completada')) {
          return b;
        }
        return {
          ...b,
          actividades: b.actividades.map((a) =>
            a.id !== undefined && idSet.has(Number(a.id)) ? { ...a, estado: 'completada' } : a
          ),
        };
      })
    );
  }, []);

  // Única vía de guardado contra el servidor: envía, y fusiona la respuesta sin perder ediciones en vuelo
  const syncNow = async (sent: Bitacora, opts?: { mode?: 'replace' | 'merge' }) => {
    const deletedIds = Array.from(pendingDeletedIds.current);
    setAutoSaveStatus('saving');
    try {
      const res = await api.saveBitacora(sent, currentUser?.id, { mode: opts?.mode, deletedIds });
      deletedIds.forEach((id) => pendingDeletedIds.current.delete(id));
      if (res.closed_lineage_ids && res.closed_lineage_ids.length > 0) {
        applyClosedLineageToHistorial(res.closed_lineage_ids);
      }
      if (res.bitacora) {
        setBitacora((prev) => {
          const m = mergeSavedBitacora(prev, sent, res.bitacora, pendingDeletedIds.current);
          if (m.clean) {
            lastSavedSignature.current = getBitacoraSignature(m.bitacora, m.bitacora.colaborador, m.bitacora.user_id);
          }
          return m.bitacora;
        });
      }
      setAutoSaveStatus('saved');
      setLastSavedTime(new Date());
      setLastSyncErrorMessage(null);
      return res;
    } catch (err: any) {
      // Permitir el reintento automático (el borrador local ya está a salvo)
      lastSavedSignature.current = '';
      setAutoSaveStatus('error');
      setLastSyncErrorMessage(err?.message || 'Error desconocido de sincronización en servidor');
      throw err;
    }
  };

  // Reintento automático tras un error de sincronización: cada 30 s y al recuperar la conexión
  useEffect(() => {
    if (autoSaveStatus !== 'error' || !currentUser?.id) return;
    const nudge = () => setSyncNudge((n) => n + 1);
    const interval = setInterval(nudge, 30000);
    window.addEventListener('online', nudge);
    return () => {
      clearInterval(interval);
      window.removeEventListener('online', nudge);
    };
  }, [autoSaveStatus, currentUser?.id]);

  // Auto-guardado local y sincronización debounced con el backend
  useEffect(() => {
    if (isSwitchingDateRef.current || !bitacora.fecha) return;

    // Solo auto-guardar si hay un usuario activamente logueado
    if (!currentUser || !currentUser.id) return;

    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser.id;
    const colab = effectiveUser.full_name;

    // SEGURO CRÍTICO CONTRA CONTAMINACIÓN DE SESIONES:
    // Si la bitácora en memoria pertenece a otro usuario que no es el efectivo, jamás guardarla
    if (bitacora.user_id && bitacora.user_id !== uid) {
      return;
    }
    if (bitacora.colaborador && colab && bitacora.colaborador.toLowerCase() !== colab.toLowerCase() && bitacora.user_id !== uid) {
      return;
    }

    // Persistir siempre el borrador en localStorage de manera segura (una sola serialización JSON)
    const serializedBitacora = JSON.stringify(bitacora);
    safeSetItem(getDraftKey(uid, bitacora.fecha), serializedBitacora);
    if (!activeProxyUser) {
      safeSetItem('active_bitacora', serializedBitacora);
    }

    const currentSignature = getBitacoraSignature(bitacora, colab, uid);

    if (currentSignature === lastSavedSignature.current) {
      return;
    }

    // Debounce de 600ms antes de llamar al servidor
    const timer = setTimeout(async () => {
      try {
        const payload: Bitacora = {
          ...bitacora,
          colaborador: colab,
          user_id: uid,
        };
        const result = await syncNow(payload);

        // Actualizar historial local silenciosamente solo si estamos en la bitácora personal
        if (!activeProxyUser && result?.bitacora) {
          setHistorial((prev) => {
            const idx = prev.findIndex((b) => b.id === result.bitacora.id || (b.fecha === payload.fecha && b.user_id === payload.user_id));
            if (idx >= 0) {
              const next = [...prev];
              next[idx] = result.bitacora;
              return next;
            }
            return [result.bitacora, ...prev];
          });
        }
      } catch (err: any) {
        console.warn('Auto-save error:', err);
      }
    }, 600);

    return () => clearTimeout(timer);
  }, [bitacora, currentUser, activeProxyUser, syncNudge]);

  // Cargar configuración pública de marca/sistema incluso antes de iniciar sesión (para LoginPage)
  useEffect(() => {
    api.getSettings().then((s) => {
      if (s) setSystemSettings(s);
    }).catch(() => {});
  }, []);

  // Carga inicial de datos con aislamiento estricto de usuario
  const loadInitialData = async (userOverride?: User | null) => {
    try {
      const activeUser = userOverride !== undefined
        ? userOverride
        : (currentUser || (localStorage.getItem('auth_user') ? JSON.parse(localStorage.getItem('auth_user')!) : null));

      if (!activeUser || !activeUser.id) return;

      pruneOldBitacoraDrafts();
      const todayStr = getInitialDateFromUrl(getTodayLocalDateStr());

      const [uList, tList, todayServerList, sysSettings, srvNotifs, myTargets] = await Promise.all([
        api.getUsers(),
        api.getTeams().catch(() => []),
        api.getBitacoras(todayStr, undefined, undefined, activeUser.id, activeUser.id).catch(() => []),
        api.getSettings().catch(() => ({ hora_inicio_default: '08:30' })),
        api.getNotifications(activeUser.id).catch(() => []),
        api.getMyDelegatedTargets(activeUser.id).catch(() => []),
      ]);
      setUsers(uList);
      setTeams(tList);
      setDelegatedTargets(myTargets);
      if (activeProxyUser && !myTargets.some((t: User) => t.id === activeProxyUser.id)) {
        setActiveProxyUser(null);
      }
      if (sysSettings) {
        setSystemSettings(sysSettings);
      }
      if (Array.isArray(srvNotifs) && srvNotifs.length > 0) {
        setNotifications((prev) => {
          const existingIds = new Set(prev.map((n) => n.id));
          const newFromSrv = srvNotifs.filter((n) => !existingIds.has(n.id));
          const merged = [...newFromSrv, ...prev].slice(0, 50);
          safeSetItem('system_notifications_history', JSON.stringify(merged));
          return merged;
        });
      }
      refreshPapeleraCount();

      const defaultStart = sysSettings?.hora_inicio_default || '08:30';

      if (activeUser) {
        // Sincronización en segundo plano de borradores de fechas anteriores que no llegaron al servidor
        // (corte de red, servidor caído). Solo se envían cambios reales y sin pisar datos más recientes.
        try {
          const draftPrefix = `bitacora_draft_${activeUser.id}_`;
          const draftKeys: string[] = [];
          for (let i = 0; i < localStorage.length; i++) {
            const k = localStorage.key(i);
            if (k && k.startsWith(draftPrefix)) draftKeys.push(k);
          }
          for (const k of draftKeys) {
            const dStr = k.replace(draftPrefix, '');
            if (!dStr || dStr === todayStr) continue;
            const pastDraft = getBestLocalDraft(activeUser.id, dStr, activeUser.full_name);
            if (!pastDraft || !Array.isArray(pastDraft.actividades) || pastDraft.actividades.length === 0) continue;
            if (!pastDraft.actividades.some((a) => !a.is_deleted && !isPersistedId(a.id))) continue;
            // Envío seguro en modo merge (solo agrega actividades nuevas no sincronizadas, jamás pisa el servidor)
            const payload: Bitacora = { ...pastDraft, user_id: activeUser.id, colaborador: activeUser.full_name };
            api.saveBitacora(payload, activeUser.id, { mode: 'merge' }).then((res) => {
              if (res?.bitacora) safeSetItem(k, JSON.stringify(res.bitacora));
              showToast('info', `Se sincronizaron cambios pendientes de tu bitácora del ${dStr}.`);
            }).catch(console.warn);
          }
        } catch (e) {
          console.warn('[SmartSync] Error verificando borradores previos:', e);
        }

        const todayMatch = todayServerList.find(
          (b) =>
            (b.user_id === activeUser.id ||
              b.colaborador.toLowerCase() === activeUser.full_name.toLowerCase() ||
              (activeUser.username && b.colaborador.toLowerCase() === activeUser.username.toLowerCase())) &&
            b.fecha === todayStr
        );

        // Mejor borrador local para hoy del usuario activo
        const localDraft = getBestLocalDraft(activeUser.id, todayStr, activeUser.full_name);

        if (todayMatch) {
          // El servidor es la base; del borrador solo se rescata lo que no llegó al servidor
          const r = reconcileDraftWithServer(todayMatch, localDraft);
          setBitacora(r.bitacora);
          setIsGenerated(isClosedEstado(r.bitacora.estado));
          lastSavedSignature.current = getBitacoraSignature(r.bitacora, activeUser.full_name, activeUser.id);
          safeSetItem(getDraftKey(activeUser.id, todayStr), JSON.stringify(r.bitacora));
          if (r.hasLocalChanges) {
            syncNow({ ...r.bitacora, colaborador: activeUser.full_name, user_id: activeUser.id })
              .then(() => showToast('success', 'Se recuperaron y sincronizaron cambios locales que estaban pendientes.'))
              .catch(console.warn);
          }
        } else if (localDraft) {
          setBitacora(localDraft);
          setIsGenerated(isClosedEstado(localDraft.estado));
          lastSavedSignature.current = getBitacoraSignature(localDraft, activeUser.full_name, activeUser.id);
          if ((localDraft.actividades || []).some((a) => !a.is_deleted)) {
            syncNow({ ...localDraft, colaborador: activeUser.full_name, user_id: activeUser.id }, { mode: 'merge' })
              .catch(console.warn);
          }
        } else {
          // Inicializar bitácora limpia para el usuario activo sin residuos de sesiones anteriores
          setBitacora({
            ...defaultBitacora,
            fecha: todayStr,
            hora_inicio: defaultStart,
            colaborador: activeUser.full_name,
            user_id: activeUser.id,
            area: activeUser.team_name || 'Sistemas',
            actividades: [],
          });
          setIsGenerated(false);
          lastSavedSignature.current = '';
        }
      }
    } catch (e) {
      console.warn('Initial data load error:', e);
    }
  };

  useEffect(() => {
    if (currentUser?.id) {
      loadInitialData(currentUser);
    }
  }, [currentUser?.id]);

  // Forzar sincronización completa con la nube a demanda
  const handleForceSyncCloud = async () => {
    if (!bitacora.colaborador || !bitacora.fecha) {
      showToast('error', 'No hay datos válidos para sincronizar');
      return;
    }
    const effectiveUser = activeProxyUser || currentUser;
    try {
      const payload: Bitacora = {
        ...bitacora,
        colaborador: effectiveUser?.full_name || bitacora.colaborador,
        user_id: effectiveUser?.id || bitacora.user_id,
      };
      const res = await syncNow(payload);
      const count = (res.bitacora?.actividades || bitacora.actividades).filter((a) => !a.is_deleted).length;
      showToast('success', `¡Bitácora sincronizada exitosamente con el servidor (${count} actividades guardadas en la nube)!`);
    } catch (err: any) {
      showToast('error', `Error al sincronizar con el servidor: ${err.message || 'Fallo de conexión'}`);
    }
  };

  // Sincronizar título de página y favicon con la configuración institucional
  useEffect(() => {
    if (systemSettings) {
      if (systemSettings.system_title) {
        document.title = systemSettings.system_title;
      }
      if (systemSettings.favicon_url) {
        const link = (document.querySelector("link[rel*='icon']") as HTMLLinkElement) || document.createElement('link');
        link.type = 'image/x-icon';
        link.rel = 'shortcut icon';
        link.href = systemSettings.favicon_url;
        document.getElementsByTagName('head')[0].appendChild(link);
      }
    }
  }, [systemSettings]);

  const handleFieldChange = (field: keyof Bitacora, value: any) => {
    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || latestBitacoraRef.current.colaborador;

    const updated: Bitacora = { ...latestBitacoraRef.current, [field]: value };
    if (field === 'colaborador' && currentUser?.role === 'admin') {
      const matched = users.find((u) => u.full_name.toLowerCase() === String(value).toLowerCase());
      if (matched) {
        updated.user_id = matched.id;
      }
    }
    latestBitacoraRef.current = updated;
    setBitacora(updated);

    const isHeaderOnlyField =
      field === 'hora_inicio' ||
      field === 'area' ||
      field === 'pendientes' ||
      field === 'necesita_apoyo' ||
      field === 'apoyo_detalle' ||
      field === 'prioridad_siguiente';

    // Si la bitácora ya existe en servidor y el cambio es solo de cabecera,
    // enviamos PATCH ligero /api/bitacoras/:id/header sin re-subir el arreglo de actividades.
    if (isHeaderOnlyField && isPersistedId(updated.id) && uid) {
      lastSavedSignature.current = getBitacoraSignature(updated, colab, uid);
      clearHeaderSaveTimer();
      const snap = updated;
      headerSaveTimerRef.current = setTimeout(async () => {
        headerSaveTimerRef.current = null;
        try {
          setAutoSaveStatus('saving');
          await api.updateBitacoraHeader({
            id: Number(snap.id),
            fecha: snap.fecha,
            user_id: uid,
            colaborador: colab,
            hora_inicio: snap.hora_inicio,
            area: snap.area,
            pendientes: snap.pendientes,
            necesita_apoyo: snap.necesita_apoyo,
            apoyo_detalle: snap.apoyo_detalle,
            prioridad_siguiente: snap.prioridad_siguiente,
          });
          setAutoSaveStatus('saved');
          setLastSavedTime(new Date());
        } catch (err: any) {
          lastSavedSignature.current = '';
          setAutoSaveStatus('error');
          setLastSyncErrorMessage(err?.message || 'Error al guardar cabecera de bitácora');
        }
      }, 500);
    }
  };

  const handleDateChange = async (newDate: string) => {
    if (!newDate || newDate === bitacora.fecha) return;
    clearHeaderSaveTimer();
    isSwitchingDateRef.current = true;
    const mySeq = ++switchSeqRef.current;

    const effectiveUser = activeProxyUser || currentUser;
    const activeUid = effectiveUser?.id || bitacora.user_id;
    const activeName = effectiveUser?.full_name || bitacora.colaborador;
    const requestingUid = currentUser?.id;

    // 1. Guardar la bitácora del día actual solo si hay cambios pendientes sin guardar
    if (bitacora.fecha && activeName) {
      const currentDraftKey = getDraftKey(activeUid, bitacora.fecha);
      localStorage.setItem(currentDraftKey, JSON.stringify(bitacora));

      const hasPendingChanges =
        getBitacoraSignature(bitacora, activeName, activeUid) !== lastSavedSignature.current;
      if (hasPendingChanges && (bitacora.actividades.length > 0 || bitacora.pendientes || bitacora.prioridad_siguiente)) {
        api.saveBitacora({
          ...bitacora,
          colaborador: activeName,
          user_id: activeUid,
        }, requestingUid).catch((e) => console.warn('Background save before date switch:', e));
      }
    }

    try {
      // 2. Consultar al backend por la bitácora de la nueva fecha
      const serverBitacoras = await api.getBitacoras(newDate, undefined, undefined, requestingUid, activeUid);
      if (mySeq !== switchSeqRef.current) return;
      const serverMatch = serverBitacoras.find(
        (b) =>
          (b.user_id === activeUid ||
            b.colaborador.toLowerCase() === activeName.toLowerCase() ||
            (effectiveUser?.username && b.colaborador.toLowerCase() === effectiveUser.username.toLowerCase())) &&
          b.fecha === newDate
      );

      // Obtener el borrador local para la nueva fecha
      const localDraft = getBestLocalDraft(activeUid, newDate, activeName);

      // REGLA 1: Si existe en el servidor, es la base; se rescata solo lo que el borrador no llegó a subir
      if (serverMatch) {
        const r = reconcileDraftWithServer(serverMatch, localDraft);
        setBitacora(r.bitacora);
        setIsGenerated(isClosedEstado(r.bitacora.estado));
        lastSavedSignature.current = getBitacoraSignature(r.bitacora, activeName, activeUid);
        setAutoSaveStatus('saved');
        setLastSavedTime(new Date());
        if (r.hasLocalChanges) {
          syncNow({ ...r.bitacora, colaborador: activeName, user_id: activeUid }).catch(console.warn);
        }
        return;
      }

      // REGLA 2: Si no existe en el backend, usar el borrador local y subirlo de forma segura
      if (localDraft) {
        setBitacora(localDraft);
        setIsGenerated(false);
        lastSavedSignature.current = getBitacoraSignature(localDraft, activeName, activeUid);
        if ((localDraft.actividades || []).some((a) => !a.is_deleted)) {
          syncNow({ ...localDraft, colaborador: activeName, user_id: activeUid }, { mode: 'merge' }).catch(console.warn);
        }
        return;
      }

      // 4. Si no hay nada, inicializar bitácora limpia vacía para esa fecha
      const cleanBitacora: Bitacora = {
        ...defaultBitacora,
        id: undefined,
        fecha: newDate,
        hora_inicio: systemSettings?.hora_inicio_default || bitacora.hora_inicio || '08:30',
        colaborador: activeName,
        user_id: activeUid,
        area: effectiveUser?.team_name || currentUser?.team_name || bitacora.area || 'Sistemas',
        actividades: [],
        pendientes: '',
        necesita_apoyo: 'No',
        apoyo_detalle: '',
        prioridad_siguiente: '',
      };
      setBitacora(cleanBitacora);
      setIsGenerated(false);
      lastSavedSignature.current = getBitacoraSignature(cleanBitacora, cleanBitacora.colaborador, cleanBitacora.user_id);
      setAutoSaveStatus('idle');
    } catch (e) {
      console.warn('Error fetching bitacora for date:', newDate, e);
    } finally {
      setTimeout(() => {
        isSwitchingDateRef.current = false;
      }, 50);
    }
  };

  // Sincronización bidireccional con la URL (?view=...&fecha=...) para soportar F5 y botones Atrás/Adelante
  useUrlNavigation({
    viewMode,
    setViewMode,
    fecha: bitacora.fecha,
    onDateChange: handleDateChange,
    enabled: Boolean(currentUser),
  });

  // Nota UX: No resetear `bitacora.fecha` ni recargar la vista en `visibilitychange`/`focus`
  // para que el usuario pueda cambiar de pestaña o ventana sin perder el día que está revisando.

  const reloadActiveBitacora = async () => {
    refreshPapeleraCount();
    const effectiveUser = activeProxyUser || currentUser;
    const activeUid = effectiveUser?.id || bitacora.user_id;
    const activeName = effectiveUser?.full_name || bitacora.colaborador;
    try {
      const serverBitacoras = await api.getBitacoras(bitacora.fecha, undefined, undefined, currentUser?.id, activeUid);
      const serverMatch = serverBitacoras.find(
        (b) =>
          (b.user_id === activeUid ||
            b.colaborador.toLowerCase() === activeName.toLowerCase() ||
            (effectiveUser?.username && b.colaborador.toLowerCase() === effectiveUser.username.toLowerCase())) &&
          b.fecha === bitacora.fecha
      );
      if (serverMatch) {
        // Conservar ediciones locales aún no guardadas (no pisar con la versión del servidor)
        setBitacora((prev) => (prev.fecha === serverMatch.fecha ? reconcileDraftWithServer(serverMatch, prev).bitacora : prev));
        setIsGenerated(isClosedEstado(serverMatch.estado));
      }
    } catch (e) {
      console.warn('Error reloading bitacora:', e);
    }
  };

  // Alternar entre bitácora personal y Modo Apoyo
  const handleSelectProxyUser = async (targetUser: User | null) => {
    clearHeaderSaveTimer();
    const mySeq = ++switchSeqRef.current;
    // 1. Guardar de inmediato cualquier cambio pendiente de la bitácora activa en memoria
    const currentEffective = activeProxyUser || currentUser;
    if (currentEffective && bitacora.fecha) {
      localStorage.setItem(getDraftKey(currentEffective.id, bitacora.fecha), JSON.stringify(bitacora));
      if (!activeProxyUser) {
        localStorage.setItem('active_bitacora', JSON.stringify(bitacora));
      }
      const hasPending =
        getBitacoraSignature(bitacora, currentEffective.full_name, currentEffective.id) !== lastSavedSignature.current;
      if (hasPending && bitacora.actividades.length > 0) {
        api.saveBitacora({
          ...bitacora,
          colaborador: currentEffective.full_name,
          user_id: currentEffective.id,
        }, currentUser?.id).catch((e) => console.warn('Sync before switching proxy:', e));
      }
    }

    isSwitchingDateRef.current = true;
    setActiveProxyUser(targetUser);

    const newTarget = targetUser || currentUser;
    const targetDate = bitacora.fecha || getTodayLocalDateStr();

    if (!newTarget || !newTarget.id) {
      isSwitchingDateRef.current = false;
      return;
    }

    try {
      setAutoSaveStatus('saving');
      // Consultar servidor con requesting_user_id real y target user_id correcto
      const serverBitacoras = await api.getBitacoras(targetDate, undefined, undefined, currentUser?.id, newTarget.id);
      if (mySeq !== switchSeqRef.current) return;
      const serverMatch = serverBitacoras.find(
        (b) => (b.user_id === newTarget.id || b.colaborador.toLowerCase() === newTarget.full_name.toLowerCase()) && b.fecha === targetDate
      );

      const localDraft = getBestLocalDraft(newTarget.id, targetDate, newTarget.full_name);

      let nextBitacora: Bitacora;
      let pushMode: 'replace' | 'merge' | null = null;

      if (serverMatch) {
        const r = reconcileDraftWithServer(serverMatch, localDraft);
        nextBitacora = r.bitacora;
        if (r.hasLocalChanges) pushMode = 'replace';
      } else if (localDraft) {
        nextBitacora = localDraft;
        if ((localDraft.actividades || []).some((a) => !a.is_deleted)) pushMode = 'merge';
      } else {
        nextBitacora = {
          ...defaultBitacora,
          fecha: targetDate,
          hora_inicio: systemSettings?.hora_inicio_default || '08:30',
          colaborador: newTarget.full_name,
          user_id: newTarget.id,
          area: newTarget.team_name || 'Sistemas',
          actividades: [],
          estado: 'borrador',
        };
      }

      setBitacora(nextBitacora);
      setIsGenerated(nextBitacora.estado === 'generada' || nextBitacora.estado === 'cerrada' || nextBitacora.estado === 'cerrada_sistema');
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, newTarget.full_name, newTarget.id);
      setAutoSaveStatus('saved');
      if (pushMode) {
        syncNow({ ...nextBitacora, colaborador: newTarget.full_name, user_id: newTarget.id }, { mode: pushMode }).catch(console.warn);
      }

      if (targetUser) {
        showToast('info', `Modo Apoyo activado: registrando tareas para ${targetUser.full_name}`, '🤝 Modo Apoyo');
      } else {
        showToast('info', 'Has vuelto a tu bitácora personal', '👤 Mi Bitácora');
      }
    } catch (e) {
      console.warn('Error switching proxy target:', e);
      setAutoSaveStatus('error');
    } finally {
      setTimeout(() => {
        isSwitchingDateRef.current = false;
      }, 50);
    }
  };

  const handleUserUpdated = (updatedUser: User) => {
    setCurrentUser(updatedUser);
    localStorage.setItem('auth_user', JSON.stringify(updatedUser));
    localStorage.removeItem('bitacora_user');
    if (bitacora.user_id === updatedUser.id) {
      setBitacora((prev) => ({ ...prev, colaborador: updatedUser.full_name }));
    }
    showToast('success', 'Perfil y datos actualizados correctamente', 'Perfil Guardado');
  };

  const handleActivityRestoredFromPapelera = (restoredAct: any, bitacoraFecha?: string) => {
    refreshPapeleraCount();
    if (restoredAct?.id !== undefined) pendingDeletedIds.current.delete(String(restoredAct.id));
    const matchesCurrentBitacora =
      restoredAct?.bitacora_id && bitacora.id
        ? Number(restoredAct.bitacora_id) === Number(bitacora.id)
        : (!bitacoraFecha || bitacoraFecha === bitacora.fecha) &&
          (restoredAct?.bitacora_user_id == null ||
            bitacora.user_id == null ||
            Number(restoredAct.bitacora_user_id) === Number(bitacora.user_id));

    if (matchesCurrentBitacora) {
      setBitacora((prev) => {
        if (restoredAct?.bitacora_id && prev.id && Number(restoredAct.bitacora_id) !== Number(prev.id)) {
          return prev;
        }
        const exists = prev.actividades.some((a) => a.id === restoredAct.id);
        const rawActs = exists
          ? prev.actividades.map((a) => (a.id === restoredAct.id ? { ...restoredAct, is_deleted: 0 } : a))
          : [...prev.actividades, { ...restoredAct, is_deleted: 0 }];
        return {
          ...prev,
          actividades: recalculateActivitiesNetDurations(rawActs, prev.fecha),
        };
      });
      showToast('success', 'Actividad recuperada y añadida a tus actividades activas', 'Recuperada');
    } else {
      showToast('info', `Actividad recuperada en la bitácora del ${bitacoraFecha || 'origen'}`, 'Restaurada');
      if (!restoredAct?.bitacora_user_id || restoredAct.bitacora_user_id === bitacora.user_id) {
        reloadActiveBitacora();
      }
    }
  };

  const persistNewActividadAtomically = async (newAct: Actividad, targetFecha: string) => {
    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id || bitacora.user_id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    if (!uid || !targetFecha) return;

    try {
      setAutoSaveStatus('saving');
      const res = await api.createActividadAtomica({
        ...newAct,
        bitacora_id: typeof bitacora.id === 'number' ? bitacora.id : undefined,
        fecha: targetFecha,
        user_id: uid,
        colaborador: colab,
        area: bitacora.area,
        hora_inicio_jornada: bitacora.hora_inicio,
        requesting_user_id: currentUser?.id,
      });
      if (res.closed_lineage_ids && res.closed_lineage_ids.length > 0) {
        applyClosedLineageToHistorial(res.closed_lineage_ids);
      }
      setBitacora((prev) => {
        if (prev.fecha !== targetFecha) return prev;
        if (uid && prev.user_id && prev.user_id !== uid) return prev;
        const serverActs = res.bitacora_actividades || [];
        const serverUids = new Set(serverActs.map((a) => a.client_uid).filter(Boolean));
        const serverIds = new Set(serverActs.map((a) => String(a.id)));
        // Conservar cualquier actividad optimista adicional aún en vuelo
        const inflightExtras = prev.actividades.filter(
          (a) =>
            !isPersistedId(a.id) &&
            a.id !== newAct.id &&
            !(a.client_uid && serverUids.has(a.client_uid)) &&
            !serverIds.has(String(a.id))
        );
        const mergedActs =
          inflightExtras.length > 0
            ? recalculateActivitiesNetDurations([...serverActs, ...inflightExtras], prev.fecha)
            : serverActs;
        const synced: Bitacora = {
          ...prev,
          id: res.bitacora_id || prev.id,
          tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
          actividades: mergedActs,
        };
        if (inflightExtras.length === 0 && !headerSaveTimerRef.current) {
          lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
        }
        return synced;
      });
      setAutoSaveStatus('saved');
      setLastSavedTime(new Date());
    } catch (err: any) {
      // Si falla por red, reactivar el auto-guardado completo con respaldo local
      lastSavedSignature.current = '';
      setAutoSaveStatus('error');
      setLastSyncErrorMessage(err?.message || 'Error al registrar actividad en el servidor');
      setSyncNudge((n) => n + 1);
    }
  };

  const handleAddActividad = (actData?: Actividad) => {
    const hIni = actData?.hora_inicio !== undefined ? actData.hora_inicio : (bitacora.hora_inicio || '08:30');
    const durMin = actData?.duracion_min !== undefined ? actData.duracion_min : 30;
    const hFin = actData?.hora_fin || (hIni ? calculateHoraFin(hIni, durMin, bitacora.fecha) : '');
    const clientUid =
      actData?.client_uid ||
      (typeof actData?.id === 'string' && actData.id.startsWith('act-')
        ? actData.id
        : `act-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`);

    const newAct: Actividad = {
      ...(actData || {}),
      id: clientUid,
      client_uid: clientUid,
      orden: bitacora.actividades.length,
      hora_inicio: hIni,
      hora_fin: hFin,
      duracion_min: durMin,
      tipo_trabajo: actData?.tipo_trabajo || 'Desarrollo',
      descripcion: actData?.descripcion || '',
      para_cliente: actData?.para_cliente || '',
      estado: actData?.estado || 'completada',
    };

    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    const targetFecha = bitacora.fecha;

    const nextActs = recalculateActivitiesNetDurations([...bitacora.actividades, newAct], targetFecha);
    const nextBitacora: Bitacora = {
      ...bitacora,
      actividades: nextActs,
    };
    if (uid && !headerSaveTimerRef.current) {
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, colab, uid);
    }
    setBitacora(nextBitacora);
    void persistNewActividadAtomically(newAct, targetFecha);
  };

  const handleAddActividadConEstado = (estado: EstadoActividad) => {
    const clientUid = `act-${Date.now()}-${Math.random().toString(36).substring(2, 8)}`;
    const newAct: Actividad = {
      id: clientUid,
      client_uid: clientUid,
      orden: bitacora.actividades.length,
      hora_inicio: '',
      hora_fin: '',
      duracion_min: 0,
      tipo_trabajo: 'Desarrollo',
      descripcion: '',
      para_cliente: '',
      estado: estado,
    };
    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    const targetFecha = bitacora.fecha;

    const nextBitacora: Bitacora = {
      ...bitacora,
      actividades: [...bitacora.actividades, newAct],
    };
    if (uid && !headerSaveTimerRef.current) {
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, colab, uid);
    }
    setBitacora(nextBitacora);
    void persistNewActividadAtomically(newAct, targetFecha);
  };

  const handleUpdateActividad = (index: number, field: keyof Actividad, value: any) => {
    setBitacora((prev) => {
      const updated = [...prev.actividades];
      updated[index] = {
        ...updated[index],
        [field]: value,
      };
      const nextActs =
        field === 'hora_inicio' || field === 'hora_fin' || field === 'duracion_min'
          ? recalculateActivitiesNetDurations(updated, prev.fecha)
          : updated;
      return {
        ...prev,
        actividades: nextActs,
      };
    });
  };

  const handleUpdateActividadDetalle = async (index: number, updatedData: Partial<Actividad>) => {
    const current = bitacora.actividades[index];
    if (!current) return;

    const previousBitacora = bitacora;
    const rawActs = [...bitacora.actividades];
    rawActs[index] = {
      ...rawActs[index],
      ...updatedData,
    };
    const updatedActs = recalculateActivitiesNetDurations(rawActs, bitacora.fecha);
    const nextBitacora: Bitacora = {
      ...bitacora,
      actividades: updatedActs,
    };

    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    const persisted = isPersistedId(current.id);

    if (persisted && uid && !headerSaveTimerRef.current) {
      // Suprimir el POST /api/bitacoras redundante del debounce: la edición viaja por PUT atómico
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, colab, uid);
    }
    setBitacora(nextBitacora);

    if (persisted) {
      try {
        setAutoSaveStatus('saving');
        const res = await api.updateActividadDetalle(Number(current.id), updatedData);
        if (res.closed_lineage_ids && res.closed_lineage_ids.length > 0) {
          applyClosedLineageToHistorial(res.closed_lineage_ids);
        }
        if (res.bitacora_actividades && res.bitacora_actividades.length > 0) {
          setBitacora((prev) => {
            if (prev.fecha !== previousBitacora.fecha) return prev;
            if (uid && prev.user_id && prev.user_id !== uid) return prev;
            const synced: Bitacora = {
              ...prev,
              tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
              actividades: res.bitacora_actividades!,
            };
            if (uid && !headerSaveTimerRef.current) {
              lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
            }
            return synced;
          });
        }
        setAutoSaveStatus('saved');
        setLastSavedTime(new Date());
        showToast('success', 'Actividad actualizada');
      } catch (err: any) {
        const msg = err?.message || 'Error al guardar el detalle de la actividad';
        if (err?.status === 400 || err?.status === 403 || err?.status === 404) {
          if (uid) {
            lastSavedSignature.current = getBitacoraSignature(previousBitacora, colab, uid);
          }
          setBitacora(previousBitacora);
          setAutoSaveStatus('saved');
          showToast('error', msg, 'Acción no permitida');
        } else {
          // Fallo de red: habilitar auto-guardado diferido para reintentar automáticamente
          lastSavedSignature.current = '';
          setAutoSaveStatus('error');
          setLastSyncErrorMessage(msg);
          showToast('info', 'Cambio guardado localmente; se sincronizará al recuperar conexión');
        }
      }
    } else {
      showToast('success', 'Actividad actualizada');
    }
  };

  const handleUpdateEstado = async (index: number, nuevoEstado: EstadoActividad) => {
    const act = bitacora.actividades[index];
    if (!act || act.estado === nuevoEstado) return;

    const labelMap: Record<EstadoActividad, string> = {
      pendiente: 'Por iniciar',
      en_proceso: 'En proceso',
      en_revision: 'En revisión',
      completada: 'Completada',
    };
    const label = labelMap[nuevoEstado] || 'Actualizada';

    const previousBitacora = bitacora;
    const updatedActs = [...bitacora.actividades];
    updatedActs[index] = {
      ...updatedActs[index],
      estado: nuevoEstado,
    };
    const nextBitacora: Bitacora = {
      ...bitacora,
      actividades: updatedActs,
    };

    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    const persisted = isPersistedId(act.id);

    if (persisted && uid && !headerSaveTimerRef.current) {
      // Evitar doble escritura concurrente entre PATCH /estado y POST /api/bitacoras
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, colab, uid);
    }
    setBitacora(nextBitacora);

    if (persisted) {
      try {
        const res = await api.updateActividadEstado(Number(act.id), nuevoEstado);
        if (res.closed_lineage_ids && res.closed_lineage_ids.length > 0) {
          applyClosedLineageToHistorial(res.closed_lineage_ids);
        }
        if (res.bitacora_actividades && res.bitacora_actividades.length > 0) {
          setBitacora((prev) => {
            if (prev.fecha !== previousBitacora.fecha) return prev;
            if (uid && prev.user_id && prev.user_id !== uid) return prev;
            const synced: Bitacora = {
              ...prev,
              tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
              actividades: res.bitacora_actividades!,
            };
            if (uid && !headerSaveTimerRef.current) {
              lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
            }
            return synced;
          });
        }
        setAutoSaveStatus('saved');
        setLastSavedTime(new Date());
        showToast('info', `Tarea marcada como "${label}"`);
      } catch (err: any) {
        const msg = err?.message || 'No se pudo actualizar el estado de la tarea';
        if (err?.status === 400 || err?.status === 403 || err?.status === 404) {
          if (uid) {
            lastSavedSignature.current = getBitacoraSignature(previousBitacora, colab, uid);
          }
          setBitacora(previousBitacora);
          showToast('error', msg, 'Cambio rechazado');
        } else {
          lastSavedSignature.current = '';
          setAutoSaveStatus('error');
          setLastSyncErrorMessage(msg);
          showToast('info', `Tarea marcada como "${label}" (pendiente de sincronización)`);
        }
      }
    } else {
      showToast('info', `Tarea marcada como "${label}"`);
    }
  };

  const handleRemoveActividad = async (index: number) => {
    const act = bitacora.actividades[index];
    const persisted = !!act && isPersistedId(act.id);
    const effectiveUser = activeProxyUser || currentUser;
    const uid = effectiveUser?.id;
    const colab = effectiveUser?.full_name || bitacora.colaborador;
    const targetFecha = bitacora.fecha;

    // Registrar la eliminación pendiente: viaja en el próximo guardado aunque falle la llamada directa
    if (persisted) pendingDeletedIds.current.add(String(act.id));
    const filtered = act
      ? bitacora.actividades.filter((a) => a !== act && !(act.id !== undefined && a.id === act.id))
      : bitacora.actividades.filter((_, i) => i !== index);
    const nextBitacora: Bitacora = {
      ...bitacora,
      actividades: recalculateActivitiesNetDurations(filtered, targetFecha),
    };
    if (persisted && uid && !headerSaveTimerRef.current) {
      lastSavedSignature.current = getBitacoraSignature(nextBitacora, colab, uid);
    }
    setBitacora(nextBitacora);
    showToast('info', 'Actividad movida a la papelera (retención 15 días)');
    if (persisted) {
      try {
        const res = await api.softDeleteActividad(Number(act.id));
        pendingDeletedIds.current.delete(String(act.id));
        if (res.bitacora_actividades) {
          setBitacora((prev) => {
            if (prev.fecha !== targetFecha) return prev;
            if (uid && prev.user_id && prev.user_id !== uid) return prev;
            const synced: Bitacora = {
              ...prev,
              tiempo_total_min: res.tiempo_total_min ?? prev.tiempo_total_min,
              actividades: res.bitacora_actividades!,
            };
            if (uid && !headerSaveTimerRef.current) {
              lastSavedSignature.current = getBitacoraSignature(synced, colab, uid);
            }
            return synced;
          });
        }
        refreshPapeleraCount();
      } catch (e) {
        lastSavedSignature.current = '';
        console.warn('Error soft-deleting act (se reintentará en el próximo guardado):', e);
      }
    }
  };

  const handleSyncWithBitacora = async () => {
    try {
      const effectiveUser = activeProxyUser || currentUser;
      const colab = bitacora.colaborador || effectiveUser?.full_name || 'Juan Pérez García';
      const uid = bitacora.user_id || effectiveUser?.id;
      const res = await api.importarActividadesPendientes(colab, uid, bitacora.fecha);
      if (res.actividades && res.actividades.length > 0) {
        setBitacora((prev) => {
          const existingIds = new Set(prev.actividades.map((a) => a.id));
          const toAdd = res.actividades.filter((a) => !existingIds.has(a.id));
          return {
            ...prev,
            actividades: [...prev.actividades, ...toAdd],
          };
        });
        showToast('success', `${res.count} tareas activas importadas para hoy`, 'Sincronización Exitosa');
      } else {
        showToast('info', 'No se encontraron tareas pendientes de días anteriores para importar');
      }
    } catch (e: any) {
      console.warn('Sync error', e);
      showToast('error', 'Error al sincronizar actividades pendientes');
    }
    setViewMode('lista');
  };

  const handleGenerateBitacora = async () => {
    // 0. En Modo Apoyo, el cierre formal de jornada está reservado al titular o al auto-cierre del sistema
    if (activeProxyUser) {
      showToast('error', `El cierre formal de jornada está reservado al colaborador titular (${activeProxyUser.full_name}) o al auto-cierre nocturno del sistema. Las tareas de apoyo ya están guardadas y respaldadas.`, 'Cierre no permitido');
      return;
    }

    // 1. Validar que existan actividades registradas en la jornada
    const activeActs = (bitacora.actividades || []).filter((a) => !a.is_deleted);
    if (activeActs.length === 0) {
      showToast('error', 'Debes registrar al menos una actividad antes de generar la bitácora del día', 'Sin actividades');
      return;
    }

    // 1.5 Validar detalle de apoyo si el colaborador indicó que requiere apoyo
    if (bitacora.necesita_apoyo === 'Si' && !(bitacora.apoyo_detalle || '').trim()) {
      showToast('error', 'Especifica el detalle del apoyo que necesitas antes de generar la bitácora', 'Detalle requerido');
      return;
    }

    // 2. Si los campos de cierre están vacíos, autocompletar con texto estándar para no bloquear al usuario
    const pendientesText = bitacora.pendientes?.trim() || 'Sin tareas pendientes para otra fecha';
    const prioridadText = bitacora.prioridad_siguiente?.trim() || 'Continuar con el plan de actividades programado';


    setIsSaving(true);
    try {
      const payload: Bitacora = {
        ...bitacora,
        pendientes: pendientesText,
        prioridad_siguiente: prioridadText,
        user_id: bitacora.user_id || currentUser?.id,
        colaborador: bitacora.colaborador || currentUser?.full_name || '',
        estado: 'generada',
      };
      // El estado en memoria pasa a ser exactamente lo enviado (la respuesta se fusiona sin perder nada)
      setBitacora(payload);
      await syncNow(payload);
      setIsGenerated(true);

      import('canvas-confetti')
        .then(({ default: confetti }) => {
          confetti({
            particleCount: 80,
            spread: 70,
            origin: { y: 0.6 },
            colors: ['#0284c7', '#38bdf8', '#10b981', '#f59e0b'],
          });
        })
        .catch(() => {});

      showToast('success', '¡Bitácora guardada exitosamente en el servidor!', 'Jornada Registrada');
      setQuickCierreModalOpen(false);

      const updatedPage = await api.getBitacorasPaginated({
        requestingUserId: currentUser?.id,
        limit: 100,
        offset: 0,
        summary: true,
      });
      setHistorial(updatedPage.items);

      // Desplegar panel lateral de resumen ejecutivo (desde ahí el usuario puede copiar o compartir por WhatsApp en 1 clic)
      setMobileDrawerOpen(true);
    } catch (e: any) {
      console.error('Error generando bitacora', e);
      showToast('error', e.message || 'Error al guardar la bitácora en el servidor', 'Atención');
    } finally {
      setIsSaving(false);
    }
  };

  const handleLoadBitacora = (selected: Bitacora) => {
    clearHeaderSaveTimer();
    switchSeqRef.current += 1;
    if (selected.user_id && currentUser && Number(selected.user_id) !== Number(currentUser.id)) {
      const ownerUser =
        users.find((u) => Number(u.id) === Number(selected.user_id)) ||
        delegatedTargets.find((u) => Number(u.id) === Number(selected.user_id)) ||
        null;
      setActiveProxyUser(ownerUser);
    } else {
      setActiveProxyUser(null);
    }
    setBitacora(selected);
    setViewMode('lista');
    setIsGenerated(isClosedEstado(selected.estado));
    setAutoSaveStatus('saved');
    lastSavedSignature.current = getBitacoraSignature(selected, selected.colaborador, selected.user_id);
    showToast('info', `Cargada bitácora del ${selected.fecha}`);
  };

  const handleDeleteBitacora = async (id: number): Promise<boolean> => {
    if (!(await confirmDialog('¿Deseas eliminar este registro del historial?'))) {
      return false;
    }
    try {
      await api.deleteBitacora(id);
      setHistorial((prev) => prev.filter((b) => b.id !== id));
      showToast('info', 'Registro eliminado del historial');
      return true;
    } catch (err: any) {
      showToast('error', err?.message || 'No se pudo eliminar el registro del historial');
      return false;
    }
  };

  const handleLoginSuccess = (user: User) => {
    // 1. Resetear firma y establecer usuario
    lastSavedSignature.current = '';
    
    // 2. Inicializar de inmediato la bitácora con los datos limpios del nuevo usuario
    const todayStr = getTodayLocalDateStr();
    setBitacora({
      ...defaultBitacora,
      fecha: todayStr,
      hora_inicio: systemSettings?.hora_inicio_default || '08:30',
      colaborador: user.full_name,
      user_id: user.id,
      area: user.team_name || 'Sistemas',
      actividades: [],
      estado: 'borrador',
    });
    setHistorial([]);
    
    // 3. Establecer usuario (useEffect[currentUser?.id] ejecuta una única carga inicial limpia)
    setActiveProxyUser(null);
    setCurrentUser(user);
    
    if (user.role === 'admin' || user.role === 'lider' || user.is_leader) {
      setViewMode('equipo');
    } else {
      setViewMode('lista');
    }
  };

  const handleLogout = () => {
    clearHeaderSaveTimer();
    switchSeqRef.current += 1;
    // 1. Limpiar usuario autenticado y token de sesión
    api.logout();
    pendingDeletedIds.current.clear();
    setActiveProxyUser(null);
    setDelegatedTargets([]);
    setCurrentUser(null);
    localStorage.removeItem('auth_user');
    localStorage.removeItem('bitacora_user');
    
    // 2. Limpiar borradores globales para evitar sangrado o residuos hacia el siguiente usuario
    localStorage.removeItem('active_bitacora');
    localStorage.removeItem('bitacoras_history');
    
    // 3. Resetear memoria y estado completamente limpio
    setBitacora({
      ...defaultBitacora,
      fecha: getTodayLocalDateStr(),
      actividades: [],
      id: undefined,
      colaborador: '',
      user_id: undefined,
      pendientes: '',
      necesita_apoyo: 'No',
      apoyo_detalle: '',
      prioridad_siguiente: '',
      tiempo_total_min: 0,
      estado: 'borrador',
    });
    setHistorial([]);
    lastSavedSignature.current = '';
    setAutoSaveStatus('saved');
    setIsGenerated(false);
    setViewMode('lista');
  };

  // Sesión expirada, inválida o contraseña cambiada (401): volver al login conservando borradores locales
  useEffect(() => {
    const onExpired = () => {
      handleLogout();
      setSessionNotice('Tu sesión expiró o fue cerrada. Inicia sesión nuevamente: tus borradores locales están a salvo.');
    };
    window.addEventListener('auth:expired', onExpired);
    return () => window.removeEventListener('auth:expired', onExpired);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // El servidor exige cambiar la contraseña (403 password_change_required)
  useEffect(() => {
    const onPwRequired = () => {
      setCurrentUser((prev) => (prev ? { ...prev, must_change_password: true } : prev));
    };
    window.addEventListener('auth:password-change-required', onPwRequired);
    return () => window.removeEventListener('auth:password-change-required', onPwRequired);
  }, []);

  // Cuando nadie está autenticado, renderizar la pantalla completa de Login
  if (!currentUser) {
    return (
      <>
        {sessionNotice && (
          <div
            role="status"
            className="fixed top-4 left-1/2 -translate-x-1/2 z-[100] w-[92%] max-w-md rounded-2xl border border-amber-300 dark:border-amber-800 bg-amber-50/95 dark:bg-amber-950/90 text-amber-900 dark:text-amber-100 px-4 py-3 text-sm shadow-lg backdrop-blur flex items-start gap-3"
          >
            <span className="flex-1 leading-snug">{sessionNotice}</span>
            <button
              type="button"
              id="session-notice-close"
              onClick={() => setSessionNotice(null)}
              className="font-bold opacity-70 hover:opacity-100 cursor-pointer"
              aria-label="Cerrar aviso"
            >
              ×
            </button>
          </div>
        )}
        <LoginPage
          onLoginSuccess={(u) => {
            setSessionNotice(null);
            handleLoginSuccess(u);
          }}
          systemSettings={systemSettings || undefined}
        />
        <DialogHost />
      </>
    );
  }

  return (
    <div className="min-h-screen bg-[#F8FAFC] dark:bg-[#0F1117] text-slate-800 dark:text-slate-100 flex flex-row font-sans transition-colors duration-200">
      {/* Collapsible Sidebar Navigation with Mobile Drawer */}
      <Sidebar
        currentView={viewMode}
        onViewChange={setViewMode}
        activitiesCount={bitacora.actividades.length}
        onOpenMobileSummary={() => setMobileDrawerOpen(true)}
        currentUser={currentUser}
        onLogout={handleLogout}
        isCollapsed={sidebarCollapsed}
        onToggleCollapse={() => setSidebarCollapsed((prev) => !prev)}
        isOpenMobile={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        onOpenHelp={() => setHelpModalOpen(true)}
        systemSettings={systemSettings || undefined}
        isDark={isDark}
        onToggleTheme={toggleTheme}
        onOpenProfile={() => setUserProfileModalOpen(true)}
        onOpenPapelera={() => setPapeleraModalOpen(true)}
        papeleraCount={papeleraCount}
        notasReminderCount={notasHoy.length}
      />

      {/* Main Content Area */}
      <div className="flex-1 flex flex-col min-w-0 min-h-screen overflow-x-hidden">
        {/* Top Header Bar */}
        <TopHeader
          currentView={viewMode}
          onViewChange={setViewMode}
          currentUser={currentUser}
          bitacoraFecha={bitacora.fecha}
          activitiesCount={bitacora.actividades.length}
          onOpenProfile={() => setUserProfileModalOpen(true)}
          autoSaveStatus={autoSaveStatus}
          onForceSyncCloud={handleForceSyncCloud}
          unreadNotificationsCount={notifications.filter((n) => !n.read).length}
          onOpenNotifications={() => setNotificationsModalOpen(true)}
          onToggleMobileMenu={() => setMobileMenuOpen(true)}
          delegatedTargets={delegatedTargets}
          activeProxyUser={activeProxyUser}
          onSelectProxyUser={handleSelectProxyUser}
          onOpenErrorReport={() => setErrorReportModalOpen(true)}
          onOpenQuickNote={() => setNoteDrawer({ open: true, mode: 'quick-create', notaId: null })}
        />

        <main className="flex-1 w-full px-3 sm:px-6 py-4 sm:py-5 pb-24 md:pb-6">
          <ErrorBoundary>
          <Suspense
            fallback={
              <div className="flex items-center justify-center py-24" role="status" aria-live="polite">
                <div className="w-8 h-8 rounded-full border-3 border-slate-200 dark:border-slate-800 border-t-sky-600 dark:border-t-sky-400 animate-spin" />
                <span className="sr-only">Cargando vista…</span>
              </div>
            }
          >
          {/* VIEW 1: MI BITÁCORA */}
          {viewMode === 'lista' && (
            <div className="w-full max-w-[1440px] mx-auto space-y-4">
              {activeProxyUser && (
                <div className="bg-amber-50/80 dark:bg-amber-500/10 border border-amber-200/80 dark:border-amber-500/25 rounded-xl px-4 py-2.5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2.5">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="w-2 h-2 rounded-full bg-amber-500 shrink-0" />
                    <p className="text-xs sm:text-[13px] text-slate-700 dark:text-slate-200 truncate">
                      <span className="font-semibold text-amber-800 dark:text-amber-300">Modo Apoyo:</span>{' '}
                      registrando para <strong className="font-semibold">{activeProxyUser.full_name}</strong>
                      {activeProxyUser.team_name && (
                        <span className="text-slate-500 dark:text-slate-400 ml-1">({activeProxyUser.team_name})</span>
                      )}
                    </p>
                  </div>
                  <div className="flex items-center gap-2 self-start sm:self-center flex-wrap shrink-0">
                    {delegatedTargets.length > 1 && (
                      <select
                        id="proxy-target-select"
                        aria-label="Cambiar colaborador en modo apoyo"
                        value={activeProxyUser.id}
                        onChange={(e) => {
                          const selectedId = Number(e.target.value);
                          const target = delegatedTargets.find((t) => t.id === selectedId);
                          if (target) handleSelectProxyUser(target);
                        }}
                        className="bg-white dark:bg-[#191D28] text-xs font-medium text-amber-800 dark:text-amber-300 px-2.5 py-1.5 rounded-lg border border-amber-200 dark:border-amber-500/30 focus:outline-hidden cursor-pointer"
                      >
                        {delegatedTargets.map((t) => (
                          <option key={t.id} value={t.id} className="text-slate-800 dark:text-slate-200 bg-white dark:bg-[#191D28]">
                            {t.full_name}
                          </option>
                        ))}
                      </select>
                    )}
                    <button
                      type="button"
                      onClick={() => handleSelectProxyUser(null)}
                      className="px-2.5 py-1.5 text-xs font-medium bg-white dark:bg-[#191D28] hover:bg-amber-50 dark:hover:bg-white/[0.06] text-slate-700 dark:text-slate-200 border border-slate-200/80 dark:border-white/10 rounded-lg transition-colors cursor-pointer"
                    >
                      Salir
                    </button>
                  </div>
                </div>
              )}

              <ActividadesLista
                actividades={bitacora.actividades}
                onAddActividad={handleAddActividad}
                onUpdateActividad={handleUpdateActividad}
                onUpdateActividadDetalle={handleUpdateActividadDetalle}
                onUpdateEstado={handleUpdateEstado}
                onRemoveActividad={handleRemoveActividad}
                users={users}
                currentUser={currentUser}
                fecha={bitacora.fecha}
                onDateChange={handleDateChange}
                horaInicio={bitacora.hora_inicio}
                onHoraInicioChange={(val) => handleFieldChange('hora_inicio', val)}
                autoSaveStatus={autoSaveStatus}
                lastSavedTime={lastSavedTime}
                onForceSyncCloud={handleForceSyncCloud}
                onOpenErrorReport={() => setErrorReportModalOpen(true)}
                onOpenQuickCierre={!activeProxyUser ? () => setQuickCierreModalOpen(true) : undefined}
                isJornadaClosed={isGenerated}
                notasRecordatorio={notasHoy}
                onOpenNotaContext={(notaId) => setNoteDrawer({ open: true, mode: 'inspect', notaId })}
                onMoveToNota={handleOpenMoveToNota}
              />

              <CierreJornada
                pendientes={bitacora.pendientes}
                necesitaApoyo={bitacora.necesita_apoyo}
                apoyoDetalle={bitacora.apoyo_detalle}
                prioridadSiguiente={bitacora.prioridad_siguiente}
                isSaving={isSaving}
                onChange={handleFieldChange}
                onSubmit={handleGenerateBitacora}
                isProxyMode={Boolean(activeProxyUser)}
                proxyUserName={activeProxyUser?.full_name}
                actividades={bitacora.actividades}
                collapsible={true}
              />
            </div>
          )}

          {/* VIEW 2: ACTIVIDADES (KANBAN) */}
          {viewMode === 'kanban' && (
            <KanbanBoard
              actividades={bitacora.actividades}
              onUpdateEstado={handleUpdateEstado}
              onUpdateActividadDetalle={handleUpdateActividadDetalle}
              onAddActividadConEstado={handleAddActividadConEstado}
              onAddActividad={handleAddActividad}
              onRemoveActividad={handleRemoveActividad}
              onSyncWithBitacora={handleSyncWithBitacora}
              colaborador={bitacora.colaborador}
              users={users}
              currentUser={currentUser}
              fecha={bitacora.fecha}
              onDateChange={handleDateChange}
              onOpenNotaContext={(notaId) => setNoteDrawer({ open: true, mode: 'inspect', notaId })}
              onMoveToNota={handleOpenMoveToNota}
            />
          )}

          {/* VIEW 2.5: NOTAS & APUNTES */}
          {viewMode === 'notas' && (
            <NotasView
              currentUser={currentUser}
              users={users}
              onConvertToActividad={handleOpenConvertNotaModal}
              onShowToast={(msg, type) => showToast(type || 'info', msg)}
              onNotasChanged={() => refreshNotasHoy(bitacora.fecha)}
            />
          )}

          {/* VIEW 3: SEGUIMIENTO DE EQUIPO (Líderes y Admin) */}
          {viewMode === 'equipo' && isLider && (
            <TeamSupervisionView currentUser={currentUser} teams={teams} users={users} />
          )}

          {/* VIEW 4: DASHBOARD DE ANALÍTICA Y KPIS */}
          {viewMode === 'dashboard' && (
            <DashboardView currentUser={currentUser} teams={teams} />
          )}

          {/* VIEW 4: GESTIÓN DE USUARIOS Y EQUIPOS (Solo Admin) */}
          {viewMode === 'gestion' && isAdmin && (
            <UserManagementView
              teams={teams}
              onRefreshTeams={async () => {
                const [uList, tList] = await Promise.all([
                  api.getUsers().catch(() => users),
                  api.getTeams().catch(() => teams),
                ]);
                setUsers(uList);
                setTeams(tList);
              }}
              systemSettings={systemSettings || undefined}
              onUpdateSettings={setSystemSettings}
              currentUser={currentUser}
            />
          )}

          {/* VIEW 5: HISTORIAL */}
          {viewMode === 'historial' && (
            <HistorialView
              historial={historial}
              users={users}
              currentUser={currentUser}
              onLoadBitacora={handleLoadBitacora}
              onDeleteBitacora={handleDeleteBitacora}
            />
          )}

          {/* VIEW 6: BUZÓN DE SUGERENCIAS */}
          {viewMode === 'buzon' && (
            <BuzonView
              currentUser={currentUser}
              onShowToast={(msg, type) => showToast(type || 'info', msg)}
            />
          )}

          {/* VIEW 7: ACCESOS DIRECTOS Y BÓVEDA IT */}
          {viewMode === 'vault' && (
            <VaultView
              currentUser={currentUser}
              users={users}
              onShowToast={(msg, type) => showToast(type || 'info', msg)}
            />
          )}

          {/* VIEW 8: MANUAL DE PROCESOS & OPERACIONES */}
          {viewMode === 'manual' && (
            <ManualView
              currentUser={currentUser}
              onNavigateToView={(v) => {
                setViewMode(v);
                window.scrollTo({ top: 0, behavior: 'smooth' });
              }}
              onOpenHelpModal={() => setHelpModalOpen(true)}
            />
          )}
          </Suspense>
          </ErrorBoundary>
        </main>
      </div>

      {/* Mobile Bottom Navigation Bar (md:hidden) */}
      <BottomNav
        currentView={viewMode}
        onViewChange={(newView) => {
          setViewMode(newView);
          window.scrollTo({ top: 0, behavior: 'smooth' });
        }}
        activitiesCount={bitacora.actividades.length}
        onOpenSummary={() => setMobileDrawerOpen(true)}
        onQuickNewActivity={() => {
          if (viewMode !== 'lista' && viewMode !== 'kanban') {
            setViewMode('lista');
            window.setTimeout(() => {
              window.dispatchEvent(new CustomEvent('bitacora:open-new-activity'));
            }, 80);
          } else {
            window.dispatchEvent(new CustomEvent('bitacora:open-new-activity'));
          }
        }}
        onToggleMobileMenu={() => setMobileMenuOpen(true)}
        currentUser={currentUser}
      />

      {/* Floating Toast Notification Container */}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} />

      {/* Diálogos de confirmación/alerta propios (reemplazan window.confirm/alert) */}
      <DialogHost />

      {/* Cambio de contraseña obligatorio (contraseña temporal o débil) */}
      {currentUser.must_change_password && (
        <ForcePasswordChangeModal
          currentUser={currentUser}
          onChanged={(u) => {
            setCurrentUser(u);
            setSyncNudge((n) => n + 1);
          }}
          onLogout={handleLogout}
        />
      )}

      {/* Modal Rápido de Cierre de Jornada (acceso en 1 clic sin hacer scroll) */}
      {quickCierreModalOpen && (
        <div
          onClick={() => setQuickCierreModalOpen(false)}
          className="fixed inset-0 z-50 flex items-center justify-center p-2.5 sm:p-4 bg-slate-900/60 dark:bg-black/70 backdrop-blur-xs animate-in fade-in duration-150 overflow-y-auto overflow-x-hidden"
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="relative w-full max-w-2xl bg-white dark:bg-[#161922] rounded-2xl shadow-2xl border border-slate-200/90 dark:border-white/10 max-h-[calc(100dvh-1rem)] sm:max-h-[92dvh] my-auto flex flex-col overflow-hidden"
          >
            <div className="flex items-center justify-between px-4 sm:px-6 py-3.5 bg-slate-50/70 dark:bg-[#1A1E29] border-b border-slate-200/80 dark:border-white/[0.07] shrink-0">
              <div className="flex items-center gap-2.5">
                <div className="p-1.5 rounded-lg bg-sky-50 dark:bg-sky-500/10 text-sky-600 dark:text-sky-400 border border-sky-200/70 dark:border-sky-500/20 shrink-0">
                  <CheckCircle2 className="w-4 h-4" />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold text-slate-900 dark:text-slate-100">
                    Cierre Rápido de Jornada
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Registra pendientes o genera el resumen diario al instante
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setQuickCierreModalOpen(false)}
                className="min-w-[40px] min-h-[40px] sm:min-w-0 sm:min-h-0 p-1.5 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 hover:bg-slate-100 dark:hover:bg-white/[0.06] rounded-lg transition-colors cursor-pointer shrink-0 flex items-center justify-center"
                title="Cerrar (Esc)"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto overflow-x-hidden p-3 sm:p-4">
              <CierreJornada
                pendientes={bitacora.pendientes}
                necesitaApoyo={bitacora.necesita_apoyo}
                apoyoDetalle={bitacora.apoyo_detalle}
                prioridadSiguiente={bitacora.prioridad_siguiente}
                isSaving={isSaving}
                onChange={handleFieldChange}
                onSubmit={handleGenerateBitacora}
                isProxyMode={Boolean(activeProxyUser)}
                proxyUserName={activeProxyUser?.full_name}
                actividades={bitacora.actividades}
                collapsible={false}
              />
            </div>
          </div>
        </div>
      )}

      {/* Panel Lateral Desplegable de Resumen (Slide-over para Desktop y Móvil) */}
      <SummaryDrawer
        isOpen={mobileDrawerOpen}
        onClose={() => setMobileDrawerOpen(false)}
        bitacora={bitacora}
        isGenerated={isGenerated}
        onOpenWhatsApp={() => setWhatsAppModalOpen(true)}
      />

      {/* Modales secundarios cargados bajo demanda (code-splitting) */}
      <Suspense fallback={null}>
        {helpModalOpen && (
          <HelpGuideModal
            isOpen={helpModalOpen}
            onClose={() => setHelpModalOpen(false)}
          />
        )}

        {whatsAppModalOpen && (
          <WhatsAppShareModal
            isOpen={whatsAppModalOpen}
            onClose={() => setWhatsAppModalOpen(false)}
            bitacora={bitacora}
            currentUser={currentUser}
            users={users}
            teams={teams}
          />
        )}

        {userProfileModalOpen && (
          <UserProfileModal
            isOpen={userProfileModalOpen}
            onClose={() => setUserProfileModalOpen(false)}
            currentUser={currentUser}
            teams={teams}
            onUserUpdated={handleUserUpdated}
          />
        )}

        {papeleraModalOpen && (
          <PapeleraModal
            isOpen={papeleraModalOpen}
            onClose={() => setPapeleraModalOpen(false)}
            currentUser={currentUser}
            onActivityRestored={handleActivityRestoredFromPapelera}
            onPapeleraChanged={refreshPapeleraCount}
            currentBitacoraFecha={bitacora.fecha}
            currentBitacoraId={typeof bitacora.id === 'number' ? bitacora.id : undefined}
            currentBitacoraUserId={(activeProxyUser || currentUser)?.id ?? null}
          />
        )}

        {notificationsModalOpen && (
          <NotificationsModal
            isOpen={notificationsModalOpen}
            onClose={() => setNotificationsModalOpen(false)}
            notifications={notifications}
            onMarkAsRead={handleMarkNotificationAsRead}
            onMarkAllAsRead={handleMarkAllNotificationsAsRead}
            onClearAll={handleClearAllNotifications}
            onRemoveNotification={handleRemoveNotification}
          />
        )}

        {errorReportModalOpen && (
          <ErrorReportModal
            isOpen={errorReportModalOpen}
            onClose={() => setErrorReportModalOpen(false)}
            errorMessage={lastSyncErrorMessage}
            currentUser={currentUser}
            onRetrySync={async () => {
              await handleForceSyncCloud();
              setErrorReportModalOpen(false);
            }}
          />
        )}

        {noteDrawer.open && (
          <NotaContextDrawer
            isOpen={noteDrawer.open}
            mode={noteDrawer.mode}
            notaId={noteDrawer.notaId}
            onClose={() => setNoteDrawer((prev) => ({ ...prev, open: false }))}
            todayActividades={bitacora.actividades}
            onNotaCreatedOrUpdated={() => {
              refreshNotasHoy(bitacora.fecha);
              reloadActiveBitacora();
            }}
            onEditFullNota={(nota) => {
              setEditingFullNota(nota);
              setFullNotaModalOpen(true);
            }}
            onConvertToActividad={handleOpenConvertNotaModal}
            onShowToast={(msg, type) => showToast(type || 'info', msg)}
          />
        )}

        {fullNotaModalOpen && (
          <NotaModal
            isOpen={fullNotaModalOpen}
            onClose={() => setFullNotaModalOpen(false)}
            notaToEdit={editingFullNota}
            users={users}
            currentUser={currentUser}
            onSaved={() => {
              refreshNotasHoy(bitacora.fecha);
              reloadActiveBitacora();
            }}
            onConvertToActividad={handleOpenConvertNotaModal}
            onShowToast={(msg, type) => showToast(type || 'info', msg)}
          />
        )}

        {convertNotaPrefill && (
          <ActividadModal
            isOpen={Boolean(convertNotaPrefill)}
            onClose={() => setConvertNotaPrefill(null)}
            actividadToEdit={null}
            editIndex={null}
            onSave={handleConvertNotaSave}
            users={users}
            currentUser={currentUser}
            fecha={bitacora.fecha}
            existingActividades={bitacora.actividades}
            defaultEstado={convertNotaPrefill.estadoInicial || 'en_proceso'}
            prefillFromNota={convertNotaPrefill}
          />
        )}

        {moveToNotaTarget && (
          <MoverActividadANotaModal
            isOpen={Boolean(moveToNotaTarget)}
            onClose={() => setMoveToNotaTarget(null)}
            actividad={moveToNotaTarget.actividad}
            onConfirm={handleConfirmMoveToNota}
          />
        )}
      </Suspense>
    </div>
  );
}

export default App;
